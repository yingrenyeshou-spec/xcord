import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";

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

  if (type === "following") {
    const rows = await prisma.follow.findMany({
      where: { followerId: profileUser.id },
      orderBy: { createdAt: "desc" },
      select: {
        createdAt: true,
        following: { select: userSelect },
      },
    });

    return NextResponse.json({
      user: profileUser,
      type,
      items: rows.map((row) => ({ ...row.following, followedAt: row.createdAt })),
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

  return NextResponse.json({
    user: profileUser,
    type,
    items: rows.map((row) => ({ ...row.follower, followedAt: row.createdAt })),
  });
}
