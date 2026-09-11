import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { areFriends, ensureMutualFollowFriendship } from "@/lib/friends";

// ある相手との関係(follow / friend / pending request)の状態を返す
// プロフィールの「フレンド申請ボタン」のラベル/アクションを切替えるのに使う
export async function GET(_: Request, context: { params: Promise<{ username: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) {
    return NextResponse.json({ state: "self", isFollowing: false, isFriend: false, request: null });
  }
  const me = session.user.id;

  const target = await prisma.user.findUnique({
    where: { username: params.username.toLowerCase() },
    select: { id: true },
  });
  if (!target) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  if (target.id === me) {
    return NextResponse.json({ state: "self", isFollowing: false, isFriend: false, request: null });
  }

  const [fwd, rev, request, existingFriend] = await Promise.all([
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
  ]);

  const isFollowing = !!fwd;
  const theyFollowYou = !!rev;
  const mutual = isFollowing && theyFollowYou;
  let isFriend = existingFriend;
  let effectiveRequest = request;

  if (mutual) {
    const autoFriend = await ensureMutualFollowFriendship(me, target.id);
    isFriend = !!autoFriend;
    effectiveRequest = null;
  }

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
