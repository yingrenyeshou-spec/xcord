import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { notExpiredWhere } from "@/lib/dmPrivacy";
import { isRateLimited } from "@/lib/rateLimit";

// 2026-12-13 連続スイープ 0541 #22: グループメッセージのリアクション詳細
// (誰がリアクションしたか)。DM 版 /api/dm/messages/[msgId]/reactions・
// チャンネル版 /api/channels/messages/[messageId]/reactions と同じ形で、
// ReactionBar のホバー詳細が使う { users: [...] } を返す。
// 従来はグループ用エンドポイント自体が無く、ReactionBar にも対応 prop が
// 無いため、グループ画面のホバー詳細は常に「0人」だった。
// ReactionBar 側に groupMessageId prop を足して
// `/api/groups/messages/${groupMessageId}/reactions?emoji=...` を
// 引く配線が別途必要 (ReactionBar.tsx は本班の所有外のため未配線)。
export async function GET(req: Request, context: { params: Promise<{ msgId: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // DM 版リアクション一覧と同じ 30回/分。
  if (isRateLimited(`group-reactions-list:${session.user.id}`, 30, 60_000)) {
    return NextResponse.json({ error: "リアクション一覧の取得が多すぎます。少し待ってください" }, { status: 429 });
  }
  const { searchParams } = new URL(req.url);
  // 2026-12-14 連続スイープ 1341 #26: 切り捨てず32字超だけ拒否。
  const emoji = String(searchParams.get("emoji") || "");
  if (!emoji) return NextResponse.json({ error: "emoji必須" }, { status: 400 });
  if (emoji.length > 32) return NextResponse.json({ error: "絵文字が不正です" }, { status: 400 });

  // 期限切れメッセージのリアクション一覧は読めない (DM 版と同じ)。
  const message = await prisma.groupMessage.findFirst({
    where: { id: params.msgId, ...notExpiredWhere() },
    select: { conversationId: true, senderId: true, isSystem: true },
  });
  if (!message) return NextResponse.json({ error: "メッセージが見つかりません" }, { status: 404 });
  const member = await prisma.groupMember.findUnique({
    where: { conversationId_userId: { conversationId: message.conversationId, userId: session.user.id } },
    select: { userId: true },
  });
  if (!member) return NextResponse.json({ error: "このグループのメンバーではありません" }, { status: 403 });

  // ブロック関係 (双方向どちらか) のあるリアクターは一覧に出さない
  // (履歴のリアクション除外・リアクション配信の audience 除外と同じ線引き)。
  const blocks = await prisma.block.findMany({
    where: {
      OR: [{ blockerId: session.user.id }, { blockedId: session.user.id }],
    },
    select: { blockerId: true, blockedId: true },
  });
  const blockedIds = blocks.map((b) => (b.blockerId === session.user.id ? b.blockedId : b.blockerId));
  // 2026-12-13 連続スイープ 2141 #29: 送信者をブロック中の閲覧者には
  // 履歴で非表示のメッセージのリアクター一覧も返さない (ID 直叩き
  // 対策)。システムメッセージも対象外。どちらも存在を漏らさない
  // ため 404 にする。
  if (message.isSystem || (message.senderId !== session.user.id && blockedIds.includes(message.senderId))) {
    return NextResponse.json({ error: "メッセージが見つかりません" }, { status: 404 });
  }

  const reactionWhere = {
    messageId: params.msgId,
    emoji,
    ...(blockedIds.length > 0 ? { userId: { notIn: blockedIds } } : {}),
  };
  const [rows, total] = await Promise.all([
    prisma.groupMessageReaction.findMany({
      where: reactionWhere,
      orderBy: { createdAt: "asc" },
      take: 100,
      include: {
        user: { select: { id: true, username: true, displayName: true, avatarUrl: true, isPrivate: true, isVerified: true, isAdmin: true } },
      },
    }),
    // #29: 100 件打ち切りでも総数が分かるよう、同じ除外条件で数える。
    prisma.groupMessageReaction.count({ where: reactionWhere }),
  ]);
  return NextResponse.json({ users: rows.map((r) => ({ ...r.user, reactedAt: r.createdAt })), total });
}
