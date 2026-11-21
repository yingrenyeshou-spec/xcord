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
  // 2026-11-21 B2 (0741 #5): 投稿数はゴミ箱 (deletedAt 付き) を除く。
  _count: { select: { followers: true, following: true, posts: { where: { deletedAt: null } } } },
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
    select: { id: true, username: true, displayName: true, isPrivate: true },
  });

  if (!profileUser) {
    return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  }

  const session = await getServerSession(authOptions);
  const viewerId = session?.user?.id || null;

  // 鍵アカウントのフォロワー/フォロー中一覧は、本人・フォロワー・管理者以外には見せない
  // (投稿と同じ canViewPrivateAccount 判定。フォロー申請中はフォロワーとして数えない)。
  if (profileUser.isPrivate && viewerId !== profileUser.id) {
    const [viewer, follow] = await Promise.all([
      viewerId
        ? prisma.user.findUnique({ where: { id: viewerId }, select: { isAdmin: true } })
        : null,
      viewerId
        ? prisma.follow.findUnique({
            where: { followerId_followingId: { followerId: viewerId, followingId: profileUser.id } },
            select: { id: true },
          })
        : null,
    ]);
    if (!viewer?.isAdmin && !follow) {
      return NextResponse.json({ error: "鍵アカウントのフォロワー一覧は見ることができません" }, { status: 403 });
    }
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
