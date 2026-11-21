import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { getExcludedAuthorIds } from "@/lib/postAccess";

const USER_SELECT = {
  id: true,
  username: true,
  displayName: true,
  avatarUrl: true,
  isPrivate: true,
  isVerified: true,
  isAdmin: true,
} as const;

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const q = (searchParams.get("q") || "").trim();
  if (!q) return NextResponse.json([]);

  const session = await getServerSession(authOptions);
  const meId = session?.user?.id as string | undefined;
  const normalizedQuery = q.toLowerCase();

  // 2026-11-21 B2: ブロック/ミュート除外を take の前に DB 条件へ入れる。
  // 取得後に弾くと、上位 50 件が除外対象ばかりのときに一致が欠落する。
  const excludedIds = await getExcludedAuthorIds(meId);
  const users = await prisma.user.findMany({
    where: {
      OR: [
        { username: { contains: normalizedQuery } },
        { displayName: { contains: q, mode: "insensitive" } },
      ],
      ...(excludedIds.size > 0 ? { id: { notIn: Array.from(excludedIds) } } : {}),
    },
    select: USER_SELECT,
    take: 50,
  });

  // 除外は上の where で済んでいるため、ここではそのまま使う。
  const visibleUsers = users;

  if (!meId) {
    return NextResponse.json(
      visibleUsers
        .sort((a, b) => compareByTextMatch(a, b, normalizedQuery))
        .slice(0, 20)
    );
  }

  const candidateIds = visibleUsers.map((user) => user.id).filter((id) => id !== meId);
  const [following, directMessageCounts] = await Promise.all([
    prisma.follow.findMany({
      where: { followerId: meId, followingId: { in: candidateIds } },
      select: { followingId: true },
    }),
    prisma.directMessage.groupBy({
      by: ["senderId", "receiverId"],
      where: {
        OR: [
          { senderId: meId, receiverId: { in: candidateIds } },
          { receiverId: meId, senderId: { in: candidateIds } },
        ],
      },
      _count: { _all: true },
    }),
  ]);

  const followingIds = new Set(following.map((follow) => follow.followingId));
  const interactionCounts = new Map<string, number>();
  for (const row of directMessageCounts) {
    const otherId = row.senderId === meId ? row.receiverId : row.senderId;
    interactionCounts.set(otherId, (interactionCounts.get(otherId) || 0) + row._count._all);
  }

  const rankedUsers = visibleUsers
    .map((user) => ({
      ...user,
      _isFollowed: followingIds.has(user.id),
      _interactionCount: interactionCounts.get(user.id) || 0,
    }))
    .sort((a, b) => {
      const textMatch = compareByTextMatch(a, b, normalizedQuery);
      if (textMatch !== 0) return textMatch;
      if (a._isFollowed !== b._isFollowed) return a._isFollowed ? -1 : 1;
      if (a._interactionCount !== b._interactionCount) return b._interactionCount - a._interactionCount;
      return a.username.localeCompare(b.username);
    })
    .slice(0, 20)
    .map(({ _isFollowed, _interactionCount, ...user }) => user);

  return NextResponse.json(rankedUsers);
}

function compareByTextMatch(
  a: { username: string; displayName: string },
  b: { username: string; displayName: string },
  normalizedQuery: string
) {
  const aRank = textMatchRank(a, normalizedQuery);
  const bRank = textMatchRank(b, normalizedQuery);
  if (aRank !== bRank) return aRank - bRank;
  return a.username.localeCompare(b.username);
}

function textMatchRank(user: { username: string; displayName: string }, normalizedQuery: string) {
  const username = user.username.toLowerCase();
  const displayName = user.displayName.toLowerCase();
  if (username.startsWith(normalizedQuery)) return 0;
  if (displayName.startsWith(normalizedQuery)) return 1;
  if (username.includes(normalizedQuery)) return 2;
  return displayName.includes(normalizedQuery) ? 3 : 4;
}
