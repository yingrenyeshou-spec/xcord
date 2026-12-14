import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { isAllowedPostImageUrl } from "@/lib/imagekitUrl";
import { TETRIS_RATING_DEFAULT } from "@/lib/tetrisRank";

// テトリス・クイックマッチの戦闘力ランキング (2026-12-14)。
// GET /api/games/tetris-rank → { me, myRank, top[] }。シーズンなし・通算。
// 更新は server.js (tetrisFinishMatch) のみ。ここは読み取り専用。

const TOP_N = 20;

export async function GET() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const userId = (session.user as { id: string }).id;
  if (isRateLimited(`game:tetris-rank:${userId}`, 60, 60 * 1000)) {
    return NextResponse.json({ error: "rate-limited" }, { status: 429 });
  }
  try {
    const [meRow, topRows] = await Promise.all([
      prisma.tetrisRating.findUnique({ where: { userId } }),
      prisma.tetrisRating.findMany({
        where: { OR: [{ wins: { gt: 0 } }, { losses: { gt: 0 } }] },
        orderBy: [{ rating: "desc" }, { wins: "desc" }, { updatedAt: "asc" }],
        take: TOP_N,
      }),
    ]);
    const me = meRow
      ? {
          rating: meRow.rating,
          wins: meRow.wins,
          losses: meRow.losses,
          peak: meRow.peak,
          streak: meRow.streak,
          bestStreak: meRow.bestStreak,
        }
      : { ...TETRIS_RATING_DEFAULT };
    const played = me.wins + me.losses > 0;
    const myRank = played
      ? (await prisma.tetrisRating.count({
          where: {
            rating: { gt: me.rating },
            OR: [{ wins: { gt: 0 } }, { losses: { gt: 0 } }],
          },
        })) + 1
      : null;
    const users = await prisma.user.findMany({
      where: { id: { in: topRows.map((r) => r.userId) } },
      select: { id: true, username: true, displayName: true, avatarUrl: true },
    });
    const byId = new Map(users.map((u) => [u.id, u]));
    const top = topRows
      .filter((r) => byId.has(r.userId))
      .map((r, i) => {
        const u = byId.get(r.userId) as { username: string; displayName: string; avatarUrl: string | null };
        return {
          rank: i + 1,
          userId: r.userId,
          username: u.username,
          displayName: u.displayName,
          avatarUrl: u.avatarUrl && isAllowedPostImageUrl(u.avatarUrl) ? u.avatarUrl : null,
          rating: r.rating,
          wins: r.wins,
          losses: r.losses,
          streak: r.streak,
          isMe: r.userId === userId,
        };
      });
    return NextResponse.json({ me, myRank, top });
  } catch {
    // migration 未着地でもロビーを壊さない (初期値で返す)。
    return NextResponse.json({ me: { ...TETRIS_RATING_DEFAULT }, myRank: null, top: [] });
  }
}
