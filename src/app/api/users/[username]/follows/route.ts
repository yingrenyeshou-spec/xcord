import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";

type FollowListType = "followers" | "following";

const userSelect = {
  id: true,
  username: true,
  displayName: true,
  bio: true,
  avatarUrl: true,
  isPrivate: true,
  isVerified: true,
  isAdmin: true,
  _count: { select: { followers: true, following: true, posts: true } },
};

export async function GET(request: Request, context: { params: Promise<{ username: string }> }) {
  const params = await context.params;
  const url = new URL(request.url);
  const type = (url.searchParams.get("type") || "following") as FollowListType;

  if (type !== "followers" && type !== "following") {
    return NextResponse.json({ error: "type が不正です" }, { status: 400 });
  }

  const profileUser = await prisma.user.findUnique({
    where: { username: params.username.toLowerCase() },
    select: { id: true, username: true, displayName: true },
  });

  if (!profileUser) {
    return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  }

  const session = await getServerSession(authOptions);
  const viewerId = session?.user?.id || null;

  if (type === "following") {
    const rows = await prisma.follow.findMany({
      where: { followerId: profileUser.id },
      orderBy: { createdAt: "desc" },
      select: {
        createdAt: true,
        following: { select: userSelect },
      },
    });

    const items = rows.map((row) => ({ ...row.following, followedAt: row.createdAt }));
    const followingIds = viewerId && items.length
      ? new Set((await prisma.follow.findMany({
          where: { followerId: viewerId, followingId: { in: items.map((item) => item.id) } },
          select: { followingId: true },
        })).map((row) => row.followingId))
      : new Set<string>();

    return NextResponse.json({
      user: profileUser,
      type,
      viewerId,
      items: items.map((item) => ({ ...item, isFollowing: followingIds.has(item.id) })),
    });
  }

  const rows = await prisma.follow.findMany({
    where: { followingId: profileUser.id },
    orderBy: { createdAt: "desc" },
    select: {
      createdAt: true,
      follower: { select: userSelect },
    },
  });

  const items = rows.map((row) => ({ ...row.follower, followedAt: row.createdAt }));
  const followingIds = viewerId && items.length
    ? new Set((await prisma.follow.findMany({
        where: { followerId: viewerId, followingId: { in: items.map((item) => item.id) } },
        select: { followingId: true },
      })).map((row) => row.followingId))
    : new Set<string>();

  return NextResponse.json({
    user: profileUser,
    type,
    viewerId,
    items: items.map((item) => ({ ...item, isFollowing: followingIds.has(item.id) })),
  });
}
