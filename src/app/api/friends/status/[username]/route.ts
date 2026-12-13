import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { areFriends } from "@/lib/friends";
import { isRateLimited } from "@/lib/rateLimit";

// ある相手との関係(follow / friend / pending request)の状態を返す
// プロフィールの「フレンド申請ボタン」のラベル/アクションを切替えるのに使う
export async function GET(_: Request, context: { params: Promise<{ username: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) {
    return NextResponse.json({ state: "self", isFollowing: false, isFriend: false, request: null });
  }
  const me = session.user.id;

  // 2026-12-07 blitz C1 (2341 #13): 兄弟ルートと同じユーザー単位
  // 30回/分のバケットを付ける (プロフィール表示のたびに走る軽量 GET)。
  if (isRateLimited(`friend-status:${me}`, 30, 60_000)) {
    return NextResponse.json({ error: "取得回数が多すぎます。少し待ってください" }, { status: 429 });
  }

  const target = await prisma.user.findUnique({
    where: { username: params.username.toLowerCase() },
    select: { id: true },
  });
  if (!target) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  if (target.id === me) {
    return NextResponse.json({ state: "self", isFollowing: false, isFriend: false, request: null });
  }

  const [fwd, rev, request, existingFriend, blockedRelation] = await Promise.all([
    prisma.follow.findUnique({ where: { followerId_followingId: { followerId: me, followingId: target.id } } }),
    prisma.follow.findUnique({ where: { followerId_followingId: { followerId: target.id, followingId: me } } }),
    prisma.friendRequest.findFirst({
      where: {
        OR: [{ senderId: me, receiverId: target.id }, { senderId: target.id, receiverId: me }],
        status: "pending",
      },
      orderBy: { createdAt: "desc" },
    }),
    areFriends(me, target.id),
    prisma.block.findFirst({
      where: {
        OR: [
          { blockerId: me, blockedId: target.id },
          { blockerId: target.id, blockedId: me },
        ],
      },
      select: { id: true },
    }),
  ]);

  // 2026-12-13 連続スイープ 1541 #54: ブロック関係では申請
  // メッセージを返さない (競合で残った pending 行の本文漏れ防止)。
  const isBlockedRelation = !!blockedRelation;
  const isFollowing = !isBlockedRelation && !!fwd;
  const theyFollowYou = !isBlockedRelation && !!rev;
  const mutual = isFollowing && theyFollowYou;
  // 2026-12-07 blitz C1 (2341 #1): GET から書き込みはしない。従来は
  // 相互フォロー時に ensureMutualFollowFriendship を呼び、プロフィール
  // を見るだけで Friendship 行の作成と保留フォロー申請の accepted 化が
  // 起きていた。isFriend は areFriends (= isMutualFollow) が相互フォロー
  // そのものから判定するため、行が無くても相互フォローなら true のまま。
  // 同期 (行の作成・申請の承認) はフォロー成立・ログイン時だけが行う
  // (呼び出し元: follow ルート・follow-requests 承認)。
  // 保留中のフレンド申請は従来どおり表示上は隠す (state は friend-auto)。
  const isFriend = existingFriend;
  let effectiveRequest = request;
  if (mutual || isBlockedRelation) effectiveRequest = null;

  const state = isFriend
    ? mutual
      ? "friend-auto"
      : "friend-manual"
    : effectiveRequest?.senderId === me
    ? "request-sent"
    : effectiveRequest?.receiverId === me
    ? "request-received"
    : "none";

  return NextResponse.json({
    state,
    isFollowing,
    theyFollowYou,
    mutual,
    isFriend,
    request: effectiveRequest ? { id: effectiveRequest.id, direction: effectiveRequest.senderId === me ? "out" : "in", message: effectiveRequest.message } : null,
    // 相互フォロー中フラグをクライアントに返し、フレンド解除ボタン無効化の判定に使う
  });
}
