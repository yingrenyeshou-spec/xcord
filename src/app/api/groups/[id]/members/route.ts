import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";
import { pushGroupMemberAdded, pushNotification } from "@/lib/realtimeNotify";
import { getNotifyExcludedRecipientIds, shouldNotify } from "@/lib/notifyPrefs";
import { isRateLimited } from "@/lib/rateLimit";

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
  const block = await prisma.block.findFirst({
    where: {
      OR: [
        { blockerId: session.user.id, blockedId: userId },
        { blockerId: userId, blockedId: session.user.id },
      ],
    },
    select: { id: true },
  });
  if (block) return NextResponse.json({ error: "ブロック関係のため招待できません" }, { status: 403 });

  // 存在しない userId の招待は upsert が FK 違反 (P2003) で 500 になるため、
  // 事前に存在確認して 404 を返す。
  const targetUser = await prisma.user.findUnique({ where: { id: userId }, select: { id: true } });
  if (!targetUser) return NextResponse.json({ error: "ユーザーが見つかりません" }, { status: 404 });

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

  // 2026-11-23 1341 #12: 人数確認＋upsert をトランザクションに包む。
  // 別々だった頃は、99人の状態で2件の同時招待が両方とも上限チェックを通過
  // して 101人になりえた。Read Committed だけだと両方が count=99 を読んで
  // しまうため Serializable＋P2034 リトライ (最大3回) で直列化する。
  // (同じユーザーの同時招待は upsert が冪等なため、そもそも増えない。)
  let joined = false;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      joined = await prisma.$transaction(async (tx) => {
        const memberCount = await tx.groupMember.count({ where: { conversationId: params.id } });
        if (memberCount >= 100) return false;
        await tx.groupMember.upsert({
          where: { conversationId_userId: { conversationId: params.id, userId } },
          update: {},
          create: { conversationId: params.id, userId },
        });
        return true;
      }, { isolationLevel: "Serializable" });
      break;
    } catch (e: any) {
      if (e?.code === "P2034" && attempt < 2) continue;
      throw e;
    }
  }
  if (!joined) {
    return NextResponse.json({ error: "このグループはメンバー上限（100人）に達しています" }, { status: 400 });
  }
  // 2026-11-22 0741 #7: 招待者をミュートした相手・グループ通知を OFF に
  // した相手には招待の DB行＋プッシュを送らない（招待自体は成立する）。
  // ブロックは上の招待行為レベルで既に 403。
  const inviteExcluded = await getNotifyExcludedRecipientIds(session.user.id, [userId]);
  const inviteNotifiable =
    !inviteExcluded.has(userId) && (await shouldNotify(userId, "group_invite"));
  if (inviteNotifiable) {
    prisma.notification.create({
      data: {
        type: "group_invite",
        recipientId: userId,
        actorId: session.user.id,
        entityId: params.id,
        contextLabel: conversation.name || "グループ",
      },
    }).catch(() => {});
  }
  // 2026-11-19 13:41 #4: 招待をグループ部屋の全員へ即時反映し、
  // 招待された本人へ通知を送る (キック時の pushGroupMemberRemoved や
  // メッセージ送信時の通知ブロックと同じ方式)。招待された本人の
  // ソケットはまだ部屋に入っていない場合があるため、emit だけでは届かず
  // pushNotification (user:<id> 部屋) が必要。失敗しても招待自体は
  // 成功しているため、レスポンスは待たずに返す。
  pushGroupMemberAdded(params.id, userId);
  if (inviteNotifiable) {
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
