import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { areFriends } from "@/lib/friends";

export async function GET(_: Request, context: { params: Promise<{ username: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  const meId = session?.user?.id;

  const user = await prisma.user.findUnique({
    where: { username: params.username.toLowerCase() },
    select: {
      id: true,
      username: true,
      displayName: true,
      bio: true,
      avatarUrl: true,
      bannerUrl: true,
      xHandle: true,
      instagramHandle: true,
      createdAt: true,
      pinnedPostIds: true,
      isPrivate: true,
      isVerified: true,
      isAdmin: true,
      avatarDecoration: true,
      badges: true,
      _count: { select: { posts: true, followers: true, following: true } },
    },
  });
  if (!user) return NextResponse.json({ error: "見つかりません" }, { status: 404 });

  let isFollowing = false;
  let isBlocked = false;
  let isMuted = false;
  let blockedByThem = false;
  let isFriend = false;
  let postNotifySubscribed = false;

  if (meId && meId !== user.id) {
    const [f, b, m, bb, friend, notifySub] = await Promise.all([
      prisma.follow.findUnique({ where: { followerId_followingId: { followerId: meId, followingId: user.id } } }),
      prisma.block.findUnique({ where: { blockerId_blockedId: { blockerId: meId, blockedId: user.id } } }),
      prisma.mute.findUnique({ where: { muterId_mutedId: { muterId: meId, mutedId: user.id } } }),
      prisma.block.findUnique({ where: { blockerId_blockedId: { blockerId: user.id, blockedId: meId } } }),
      areFriends(meId, user.id),
      prisma.postNotifySubscription.findUnique({ where: { subscriberId_targetId: { subscriberId: meId, targetId: user.id } } }),
    ]);
    isFollowing = !!f;
    isBlocked = !!b;
    isMuted = !!m;
    blockedByThem = !!bb;
    isFriend = !!friend;
    postNotifySubscribed = !!notifySub;
  }

  const canViewPosts = !user.isPrivate || !!session?.user?.isAdmin || meId === user.id || isFollowing;

  return NextResponse.json({
    ...user,
    isFollowing,
    isBlocked,
    isMuted,
    blockedByThem,
    isFriend,
    postNotifySubscribed,
    canViewPosts,
  });
}
