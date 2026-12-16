import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";
import { pushGroupMemberAdded, pushGroupMessage, pushNotification, pushUnreadChanged } from "@/lib/realtimeNotify";
import { encrypt } from "@/lib/dmCrypto";
import { decryptMessage } from "@/lib/dmPrivacy";
import { getNotifyExcludedRecipientIds, shouldNotify } from "@/lib/notifyPrefs";
import { checkRateLimited, isRateLimited, recordRateLimitHit } from "@/lib/rateLimit";
import { refreshGroupMemberHash } from "@/lib/groupMemberHash";
import { hasActiveTimeout } from "@/lib/timeout";

const userSelect = { id: true, username: true, displayName: true, avatarUrl: true } as const;

// 2026-12-09 日次 #5: システムメッセージ行を作る (ChannelMessage.isSystem と同型)。
// 加入・退出・キック・名前変更・オーナー譲渡を履歴に残す。通常メッセージと同じく
// 本文は暗号化して保存し、復号して配信する。expiresAt は付けない (履歴として残す)。
// 配信・未読はブロック関係のあるメンバーを除く (通常メッセージ送信時と同じ除外)。
// 失敗しても本体の操作は成功しているため、内部で握りつぶして throw しない。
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

// メンバー招待は既定で全員可能。onlyAdminsInvite が有効な場合はオーナー/管理人のみ。
export async function POST(req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });

  // 2026-11-22 0741 (05:41 #8 集約分): 招待の連打で通知を撒けないよう、
  // ユーザー単位で 20回/分まで。
  if (isRateLimited(`group-invite:${session.user.id}`, 20, 60_000)) {
    return NextResponse.json({ error: "招待が多すぎます。しばらくしてからお試しください" }, { status: 429 });
  }

  const [me, conversation] = await Promise.all([
    prisma.groupMember.findUnique({
      where: { conversationId_userId: { conversationId: params.id, userId: session.user.id } },
    }),
    prisma.groupConversation.findUnique({
      where: { id: params.id },
      select: { creatorId: true, onlyAdminsInvite: true, name: true },
    }),
  ]);
  if (!me || !conversation) return NextResponse.json({ error: "このグループのメンバーではありません" }, { status: 403 });
  // 2026-12-16 連続スイープ 2141 #13: タイムアウト中は招待も不可。
  if (await hasActiveTimeout(session.user.id)) {
    return NextResponse.json({ error: "タイムアウト中はメンバーを招待できません" }, { status: 403 });
  }

  const isOwner = conversation.creatorId === session.user.id;
  const isAdmin = isOwner || me.isAdmin;
  if (conversation.onlyAdminsInvite && !isAdmin) {
    return NextResponse.json({ error: "このグループではメンバーの招待は管理人のみ行えます" }, { status: 403 });
  }

  let body;
  try {
    body = (await parseJsonBody(req)) as Record<string, any> | null;
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  if (!body || typeof body !== "object") return NextResponse.json({ error: "JSONが不正です" }, { status: 400 });
  const userId = String(body.userId || "");
  if (!userId) return NextResponse.json({ error: "userIdが必要です" }, { status: 400 });
  // ブロック関係がある相手は招待できない (DM送信・リアクションと同じ双方向確認)。
  // 2026-12-14 連続スイープ 1341 #4: 招待者↔被招待者だけでなく、
  // 被招待者と既存全メンバー間も確認する。従来は第三者がブロック
  // 関係の相手を既存メンバーのいるグループへ強制同席させられた。
  const existingMembers = await prisma.groupMember.findMany({
    where: { conversationId: params.id },
    select: { userId: true },
  });
  const existingMemberIds = existingMembers.map((m) => m.userId);
  const block = await prisma.block.findFirst({
    where: {
      OR: [
        { blockerId: userId, blockedId: { in: existingMemberIds } },
        { blockerId: { in: existingMemberIds }, blockedId: userId },
      ],
    },
    select: { id: true },
  });
  if (block) return NextResponse.json({ error: "ブロック関係のため招待できません" }, { status: 403 });

  // 存在しない userId の招待は upsert が FK 違反 (P2003) で 500 になるため、
  // 事前に存在確認して 404 を返す。
  const targetUser = await prisma.user.findUnique({ where: { id: userId }, select: { id: true, displayName: true, isBot: true } });
  if (!targetUser) return NextResponse.json({ error: "ユーザーが見つかりません" }, { status: 404 });
  // 2026-12-16 日次 #6: Bot 招待を拒否する (作成・譲渡と揃える)。
  if (targetUser.isBot) return NextResponse.json({ error: "Botはグループに追加できません" }, { status: 400 });

  // 2026-11-19 13:41 #14: 招待前に既存メンバーか確認する。
  // upsert({update:{}}) だけだと既存メンバーでも {ok:true} になり
  // 「追加できた」ように見えてしまう。既存の場合は emit・通知を送らず
  // { alreadyMember: true } を返す (#4 との連携)。
  const existingMember = await prisma.groupMember.findUnique({
    where: { conversationId_userId: { conversationId: params.id, userId } },
    select: { userId: true },
  });
  if (existingMember) {
    return NextResponse.json({ ok: true, alreadyMember: true });
  }
  // 2026-12-14 連続スイープ 1341 #23: 被招待者単位の頻度上限。
  // 従来は招待者側 20回/分だけで、複数人から同一相手へ強制追加を
  // 繰り返せた。所属上限は下の Tx 内で確認する。
  // 2026-12-14 連続スイープ 2141 #20: ここではチェックのみで消費
  // しない。従来は挿入前に消費し、満員・ブロック等で失敗しても
  // 戻らなかったため、失敗する招待20回で被害者の枠を焼き切れた
  // (作成側 groups/route.ts は成功後記録)。記録は挿入成功後。
  if (checkRateLimited(`group-invite-target:${userId}`, 20, 60 * 60_000)) {
    return NextResponse.json({ error: "このユーザーは招待を受けすぎています。しばらく待ってください" }, { status: 429 });
  }

  // 2026-11-23 1341 #12: 人数確認＋招待をトランザクションに包む。
  // 別々だった頃は、99人の状態で2件の同時招待が両方とも上限チェックを通過
  // して 101人になりえた。Read Committed だけだと両方が count=99 を読んで
  // しまうため Serializable＋P2034 リトライ (最大3回) で直列化する。
  // 2026-12-11 連続スイープ 0541 グループ #4: upsert は冪等なため同時招待の
  // 両方が成功に見え、トランザクション外の通知・システムメッセージ作成が
  // 両方走って二重になっていた。トランザクション内で既存確認→挿入したか
  // どうかを返し、既存だった場合は通知・システムメッセージを送らない。
  // 同時挿入の競合は P2002／P2034 でリトライし、再試行で既存を確認する。
  let inviteResult: "inserted" | "existed" | "full" | "forbidden" | "blocked" | "targetFull" = "full";
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      inviteResult = await prisma.$transaction(async (tx) => {
        // 2026-12-12 連続スイープ 2141 #14: 権限確認 (トランザクション前の
        // 読み取り) と挿入が原子的でなく、確認後にキック・解任されたり
        // onlyAdminsInvite が有効化されても招待が通っていた。
        // Serializable トランザクション内で読み直して再確認する
        // (並走する権限変更と競合すれば P2034 でリトライされ、
        // 再試行時に新しい状態で判定される)。
        const [meNow, conversationNow] = await Promise.all([
          tx.groupMember.findUnique({
            where: { conversationId_userId: { conversationId: params.id, userId: session.user.id } },
            select: { isAdmin: true },
          }),
          tx.groupConversation.findUnique({
            where: { id: params.id },
            select: { creatorId: true, onlyAdminsInvite: true },
          }),
        ]);
        if (!meNow || !conversationNow) return "forbidden" as const;
        const isAdminNow = conversationNow.creatorId === session.user.id || meNow.isAdmin;
        if (conversationNow.onlyAdminsInvite && !isAdminNow) return "forbidden" as const;
        const already = await tx.groupMember.findUnique({
          where: { conversationId_userId: { conversationId: params.id, userId } },
          select: { userId: true },
        });
        if (already) return "existed" as const;
        // #4/#23: ブロック・所属上限も Tx 内で再確認する (確認後の
        // ブロック・他グループへの同時追加との競合対策。所属上限は
        // 作成側と同じ advisory lock で直列化する)。
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"group-member-cap:" + userId}))`;
        const membersNow = await tx.groupMember.findMany({
          where: { conversationId: params.id },
          select: { userId: true },
        });
        const memberIdsNow = membersNow.map((m) => m.userId);
        const blockNow = await tx.block.findFirst({
          where: {
            OR: [
              { blockerId: userId, blockedId: { in: memberIdsNow } },
              { blockerId: { in: memberIdsNow }, blockedId: userId },
            ],
          },
          select: { id: true },
        });
        if (blockNow) return "blocked" as const;
        const targetMembershipCount = await tx.groupMember.count({ where: { userId } });
        if (targetMembershipCount >= 100) return "targetFull" as const;
        const memberCount = membersNow.length;
        if (memberCount >= 100) return "full" as const;
        await tx.groupMember.create({
          data: { conversationId: params.id, userId },
        });
        // 2026-12-10 連続スイープ 0541 #2: 招待と同じトランザクション内で
        // memberHash を現メンバー集合から再計算する。更新しないと、招待で
        // 増えた集合のハッシュが作成時のまま残り、後から同じ集合での新規
        // 作成が P2002 → 409 で弾かれる。
        await refreshGroupMemberHash(tx, params.id);
        return "inserted" as const;
      }, { isolationLevel: "Serializable" });
      break;
    } catch (e: any) {
      if ((e?.code === "P2034" || e?.code === "P2002") && attempt < 2) continue;
      throw e;
    }
  }
  if (inviteResult === "forbidden") {
    return NextResponse.json({ error: "このグループではメンバーの招待は管理人のみ行えます" }, { status: 403 });
  }
  if (inviteResult === "blocked") {
    return NextResponse.json({ error: "ブロック関係のため招待できません" }, { status: 403 });
  }
  if (inviteResult === "targetFull") {
    return NextResponse.json({ error: "このユーザーは参加できるグループ数の上限（100）に達しています" }, { status: 403 });
  }
  if (inviteResult === "full") {
    return NextResponse.json({ error: "このグループはメンバー上限（100人）に達しています" }, { status: 400 });
  }
  if (inviteResult === "existed") {
    return NextResponse.json({ ok: true, alreadyMember: true });
  }
  // #20: 挿入が実際に成功した場合だけ被招待者の枠を記録する。
  recordRateLimitHit(`group-invite-target:${userId}`);
  // 2026-11-22 0741 #7: 招待者をミュートした相手・グループ通知を OFF に
  // した相手には招待の DB行＋プッシュを送らない（招待自体は成立する）。
  // ブロックは上の招待行為レベルで既に 403。
  const inviteExcluded = await getNotifyExcludedRecipientIds(session.user.id, [userId]);
  const inviteNotifiable =
    !inviteExcluded.has(userId) && (await shouldNotify(userId, "group_invite"));
  // 2026-12-16 連続スイープ 0741 #11: 通知行の作成を await し、成功した
  // ときだけバナー/Push を送る (従来は作成失敗でも push だけ届き、
  // キック/退出の掃除より後に行が作られると幽霊行も残りえた)。
  let inviteNotifCreated = false;
  if (inviteNotifiable) {
    try {
      await prisma.notification.create({
        data: {
          type: "group_invite",
          recipientId: userId,
          actorId: session.user.id,
          entityId: params.id,
          contextLabel: conversation.name || "グループ",
        },
      });
      inviteNotifCreated = true;
    } catch {
      // 通知行が作れなければ push も送らない (招待自体は成立している)。
    }
  }
  // 2026-11-19 13:41 #4: 招待をグループ部屋の全員へ即時反映し、
  // 招待された本人へ通知を送る (キック時の pushGroupMemberRemoved や
  // メッセージ送信時の通知ブロックと同じ方式)。招待された本人の
  // ソケットはまだ部屋に入っていない場合があるため、emit だけでは届かず
  // pushNotification (user:<id> 部屋) が必要。失敗しても招待自体は
  // 成功しているため、レスポンスは待たずに返す。
  pushGroupMemberAdded(params.id, userId);
  // 2026-12-09 日次 #5: 招待を履歴に残す (システムメッセージ行)。
  const actor = await prisma.user.findUnique({ where: { id: session.user.id }, select: { displayName: true } });
  await createGroupSystemMessage(
    params.id,
    session.user.id,
    `${actor?.displayName || "誰か"}さんが${targetUser.displayName || "誰か"}さんをグループに追加しました`
  );
  if (inviteNotifCreated) {
    pushNotification({
      recipientId: userId,
      type: "group_invite",
      actorId: session.user.id,
      entityId: params.id,
      contextLabel: conversation.name || "グループ",
    }).catch(() => {});
  }
  return NextResponse.json({ ok: true, alreadyMember: false });
}
