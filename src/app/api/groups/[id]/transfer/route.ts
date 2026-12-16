import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";
import { pushGroupMessage, pushGroupUpdated, pushNotification, pushUnreadChanged } from "@/lib/realtimeNotify";
import { encrypt } from "@/lib/dmCrypto";
import { decryptMessage } from "@/lib/dmPrivacy";
import { isRateLimited } from "@/lib/rateLimit";
import { getNotifyExcludedRecipientIds, shouldNotify } from "@/lib/notifyPrefs";
import { hasActiveTimeout } from "@/lib/timeout";

const userSelect = { id: true, username: true, displayName: true, avatarUrl: true } as const;

// 2026-12-11 連続スイープ 1341 #8: システムメッセージ行を作る
// (src/app/api/groups/[id]/route.ts の同名ヘルパーと同型。加入・退出・
// キック・名前変更・オーナー譲渡を履歴に残す)。失敗しても本体の操作は
// 成功しているため、内部で握りつぶして throw しない。
async function createGroupSystemMessage(conversationId: string, actorId: string, text: string) {
  try {
    const msg = await prisma.groupMessage.create({
      data: { conversationId, senderId: actorId, content: encrypt(text), isSystem: true },
      include: { sender: { select: userSelect } },
    });
    const view = decryptMessage(msg);
    const members = await prisma.groupMember.findMany({ where: { conversationId }, select: { userId: true } });
    const recipientIds = members.map((m) => m.userId).filter((id) => id !== actorId);
    let audienceIds = recipientIds;
    if (recipientIds.length > 0) {
      const blocks = await prisma.block.findMany({
        where: {
          OR: [
            { blockerId: actorId, blockedId: { in: recipientIds } },
            { blockerId: { in: recipientIds }, blockedId: actorId },
          ],
        },
        select: { blockerId: true, blockedId: true },
      });
      const blocked = new Set<string>();
      for (const b of blocks) blocked.add(b.blockerId === actorId ? b.blockedId : b.blockerId);
      audienceIds = recipientIds.filter((id) => !blocked.has(id));
    }
    pushGroupMessage(conversationId, view, [actorId, ...audienceIds]);
    pushUnreadChanged(audienceIds, { kind: "group", conversationId });
  } catch (e) {
    console.error("[createGroupSystemMessage] failed", e);
  }
}

// オーナー譲渡 (オーナーのみ。残留したまま譲渡できる)。
// 従来は退出 DELETE 内の自動譲渡しかなく、残ったまま譲渡する手段が無かった。
// 旧オーナーは管理人 (isAdmin: true) として残し、新オーナーも管理人にする
// (PATCH のコメントにある通り、譲渡で creatorId が移った後継者は isAdmin
// ではない場合があるため、ここでは明示的に true にする)。
// 後継者選びは退出時の自動譲渡と同じく updateMany の members.some 条件で
// 譲渡先が現メンバーであることを保証する。
export async function POST(req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 任命／解任・キックと同じ書き方で、ユーザー単位 10回/分まで。
  if (isRateLimited(`group-transfer:${session.user.id}`, 10, 60_000)) {
    return NextResponse.json({ error: "オーナー譲渡が多すぎます。しばらくしてからお試しください" }, { status: 429 });
  }
  // 2026-12-16 連続スイープ 2141 #13: タイムアウト中は譲渡も不可。
  if (await hasActiveTimeout(session.user.id)) {
    return NextResponse.json({ error: "タイムアウト中はオーナーを譲渡できません" }, { status: 403 });
  }

  let body: any;
  try {
    body = (await parseJsonBody(req)) as Record<string, any> | null;
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  const targetUserId = typeof body?.userId === "string" ? body.userId : "";
  if (!targetUserId) return NextResponse.json({ error: "譲渡先が必要です" }, { status: 400 });
  if (targetUserId === session.user.id) {
    return NextResponse.json({ error: "自分自身へ譲渡することはできません" }, { status: 400 });
  }

  const conversation = await prisma.groupConversation.findUnique({
    where: { id: params.id },
    select: { id: true, creatorId: true, name: true },
  });
  if (!conversation) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  if (conversation.creatorId !== session.user.id) {
    return NextResponse.json({ error: "オーナーの譲渡はオーナーのみ行えます" }, { status: 403 });
  }
  const target = await prisma.groupMember.findUnique({
    where: { conversationId_userId: { conversationId: params.id, userId: targetUserId } },
    select: { userId: true, notifyLevel: true, user: { select: { isBot: true } } },
  });
  if (!target) return NextResponse.json({ error: "譲渡先はグループのメンバーである必要があります" }, { status: 404 });
  // 2026-12-16 日次 #6: Bot へ譲渡すると管理不能で凍結する (サーバー譲渡と揃える)。
  if (target.user.isBot) return NextResponse.json({ error: "Botにはオーナーを譲渡できません" }, { status: 400 });

  // creatorId の書き換えと両者の isAdmin を同じトランザクションに包む。
  // updateMany の members.some 条件で、譲渡先がこの間に退出していたら
  // 0件になり、creatorId が退出済みユーザーを指すのを防ぐ (退出 DELETE
  // 内の自動譲渡と同じ方式)。
  // 2026-12-12 連続スイープ 0541 グループ #6: where に creatorId 条件も
  // 入れる。オーナー確認はトランザクション外の読み取りのため、並走する
  // 2件の譲渡が両方確認を通り、後勝ちで上書きしつつ両方「譲渡成功」
  // (システムメッセージ・通知も2重) になっていた。先に譲渡した時点で
  // creatorId が変わるため、2件目は 0件になってここで止まる。副作用
  // (システムメッセージ・通知・pushGroupUpdated) は下の transferred
  // 確認より後にあるため、実際に更新できたときだけ実行される。
  const transferred = await prisma.$transaction(async (tx) => {
    // 2026-12-12 連続スイープ 2141 #3: creatorId を変える操作 (譲渡・
    // 退出の自動譲渡・キック) をグループ単位の advisory lock で直列化する。
    // 条件付き updateMany だけでは、譲渡先の退出トランザクションが
    // メンバー削除を未コミットのまま creatorId を読み終え、その後に
    // 譲渡が members.some を旧行で通して creatorId が退出済みユーザーを
    // 指す並走が残る (退出・キック側も同じロックを取る)。
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"group-creator:" + params.id}))`;
    const res = await tx.groupConversation.updateMany({
      where: { id: params.id, creatorId: session.user.id, members: { some: { userId: targetUserId, user: { isBot: false } } } },
      data: { creatorId: targetUserId },
    });
    if (res.count === 0) return false;
    await tx.groupMember.updateMany({
      where: { conversationId: params.id, userId: { in: [session.user.id, targetUserId] } },
      data: { isAdmin: true },
    });
    return true;
  });
  if (!transferred) {
    // 0件の理由を分ける: 並走譲渡で既にオーナーでなくなっていれば 403、
    // オーナーのままなら譲渡先がこの間に退出したケースで従来通り 404。
    const current = await prisma.groupConversation.findUnique({
      where: { id: params.id },
      select: { creatorId: true },
    });
    if (current && current.creatorId !== session.user.id) {
      return NextResponse.json({ error: "オーナーの譲渡はオーナーのみ行えます" }, { status: 403 });
    }
    return NextResponse.json({ error: "譲渡先はグループのメンバーである必要があります" }, { status: 404 });
  }

  // 退出時の自動譲渡と同じく、譲渡を履歴に残し、新オーナーへ通知する。
  const [actor, successorUser] = await Promise.all([
    prisma.user.findUnique({ where: { id: session.user.id }, select: { displayName: true } }),
    prisma.user.findUnique({ where: { id: targetUserId }, select: { displayName: true } }),
  ]);
  await createGroupSystemMessage(
    params.id,
    session.user.id,
    `${actor?.displayName || "誰か"}さんがグループのオーナーを${successorUser?.displayName || "誰か"}さんに譲渡しました`
  );
  const excluded = await getNotifyExcludedRecipientIds(session.user.id, [targetUserId]);
  // 2026-12-13 連続スイープ 1541 #13: グループ内ミュート (notifyLevel "none") を見る。
  if (target.notifyLevel !== "none" && !excluded.has(targetUserId) && (await shouldNotify(targetUserId, "group_owner_transferred"))) {
    // 2026-12-16 連続スイープ 0741 #11: 作成を await し、成功したときだけ
    // バナー/Push を送る (作成失敗時の push だけ・幽霊行を防ぐ)。
    let transferNotifCreated = false;
    try {
      await prisma.notification.create({
        data: {
          type: "group_owner_transferred",
          recipientId: targetUserId,
          actorId: session.user.id,
          entityId: params.id,
          contextLabel: conversation.name || "グループ",
          preview: "グループのオーナーになりました",
        },
      });
      transferNotifCreated = true;
    } catch {
      // 通知行が作れなければ push も送らない (譲渡自体は成立している)。
    }
    if (transferNotifCreated) pushNotification({
      recipientId: targetUserId,
      type: "group_owner_transferred",
      actorId: session.user.id,
      entityId: params.id,
      contextLabel: conversation.name || "グループ",
      preview: "グループのオーナーになりました",
    }).catch(() => {});
  }
  pushGroupUpdated(params.id);

  const group = await prisma.groupConversation.findUnique({
    where: { id: params.id },
    include: { members: { select: { userId: true, isAdmin: true, joinedAt: true, user: { select: userSelect } } } },
  });
  return NextResponse.json(group);
}
