import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

// おすすめフォロー: まだフォローしていない・ブロック関係にないユーザーをフォロワー数順に提案する
export async function GET(req: Request) {
  const session = await getServerSession(authOptions);
  const meId = session?.user?.id;
  const { searchParams } = new URL(req.url);
  const limit = Math.min(Number(searchParams.get("limit")) || 5, 20);

  let excludeIds: string[] = meId ? [meId] : [];
  if (meId) {
    const [follows, blocks, blockedBy] = await Promise.all([
      prisma.follow.findMany({ where: { followerId: meId }, select: { followingId: true } }),
      prisma.block.findMany({ where: { blockerId: meId }, select: { blockedId: true } }),
      prisma.block.findMany({ where: { blockedId: meId }, select: { blockerId: true } }),
    ]);
    excludeIds = [
      ...excludeIds,
      ...follows.map((f) => f.followingId),
      ...blocks.map((b) => b.blockedId),
      ...blockedBy.map((b) => b.blockerId),
    ];
  }

  const users = await prisma.user.findMany({
    where: { id: { notIn: excludeIds } },
    select: {
      id: true,
      username: true,
      displayName: true,
      avatarUrl: true,
      bio: true,
      isPrivate: true,
      isVerified: true,
      isAdmin: true,
      _count: { select: { followers: true } },
    },
    orderBy: { followers: { _count: "desc" } },
    take: limit,
  });

  return NextResponse.json(users);
}
