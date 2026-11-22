import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { getClientIp } from "@/lib/clientIp";

// おすすめフォロー: まだフォローしていない・ブロック関係にないユーザーをフォロワー数順に提案する
export async function GET(req: Request) {
  const session = await getServerSession(authOptions);
  const meId = session?.user?.id;
  // 2026-11-22 1541 #5: ユーザー検索と同じ 30回/分に制限する。
  if (isRateLimited(`user-suggested:${meId ?? `ip:${getClientIp(req.headers)}`}`, 30, 60_000)) {
    return NextResponse.json({ error: "取得回数が多すぎます。少し待ってください" }, { status: 429 });
  }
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

  // 2026-11-22 日次 #12: 鍵アカへのフォロー申請中かどうかを付ける。
  // 申請中のユーザーは一覧に残るため、再タップで黙って取り消されないよう
  // 「申請中」と表示する（プロフィール本体と同じ扱い）。
  let requestedIds = new Set<string>();
  if (meId && users.length > 0) {
    const pending = await prisma.followRequest.findMany({
      where: { requesterId: meId, targetId: { in: users.map((u) => u.id) }, status: "pending" },
      select: { targetId: true },
    });
    requestedIds = new Set(pending.map((r) => r.targetId));
  }

  return NextResponse.json(users.map((u) => ({ ...u, followRequested: requestedIds.has(u.id) })));
}
