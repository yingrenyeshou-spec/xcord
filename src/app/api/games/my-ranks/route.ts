import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { GAME_KEYS, type GameKey } from "@/lib/gameStats";
import { isRateLimited } from "@/lib/rateLimit";

// 自分の順位だけを全ゲーム・全期間まとめて返す軽量エンドポイント。
// GET /api/games/my-ranks → { ranks: { "tictactoe:all": 3, "tictactoe:week": null, ... } }
// ランキング抜かれ通知の常時監視（RankWatchdog）が 5 分おきに 1 回だけ呼ぶ。
// 集計ルールは /api/games/leaderboard と同じ（対戦は勝利数順・3戦以上、
// ソロはベストスコア順）。自分が遊んだゲームだけ集計する（遊んでいない
// ゲームは順位が無いので null。無駄な groupBy をしないため）。

const VERSUS_GAMES: GameKey[] = ["tictactoe", "connectfour", "reversi", "fighter"];
const MIN_GAMES_FOR_VERSUS = 3;

/** 今週の月曜日 0:00 (JST・UTC+9)。leaderboard ルートと同じ定義。 */
function startOfWeek(d: Date): Date {
  const JST_OFFSET_MS = 9 * 60 * 60 * 1000;
  const jst = new Date(d.getTime() + JST_OFFSET_MS);
  const day = (jst.getUTCDay() + 6) % 7; // 月曜始まり
  const mondayJstMs = Date.UTC(jst.getUTCFullYear(), jst.getUTCMonth(), jst.getUTCDate() - day, 0, 0, 0, 0);
  return new Date(mondayJstMs - JST_OFFSET_MS);
}

type Row = { userId: string; wins: number; losses: number; draws: number; played: number; winRate: number; bestScore: number | null };

/** 1 ゲーム 1 期間の自分の順位（leaderboard ルートと同じ集計・並べ替え）。圏外は null。 */
async function myRank(game: GameKey, period: "week" | "all", meId: string): Promise<number | null> {
  const versus = (VERSUS_GAMES as string[]).includes(game);
  const where: any = { game };
  if (period === "week") where.createdAt = { gte: startOfWeek(new Date()) };

  const grouped = await prisma.gameResult.groupBy({
    by: ["userId", "result"],
    where,
    _count: { _all: true },
    _max: { score: true },
  });

  const agg = new Map<string, { wins: number; losses: number; draws: number; bestScore: number | null }>();
  for (const g of grouped) {
    const cur = agg.get(g.userId) ?? { wins: 0, losses: 0, draws: 0, bestScore: null };
    const n = g._count._all;
    if (g.result === "win") cur.wins += n;
    else if (g.result === "loss") cur.losses += n;
    else if (g.result === "draw") cur.draws += n;
    if (g._max.score !== null && g._max.score !== undefined) {
      const best = Number(g._max.score);
      cur.bestScore = cur.bestScore === null ? best : Math.max(cur.bestScore, best);
    }
    agg.set(g.userId, cur);
  }

  let rows: Row[] = [...agg.entries()].map(([userId, a]) => {
    const played = a.wins + a.losses + a.draws;
    return { userId, wins: a.wins, losses: a.losses, draws: a.draws, played, winRate: played > 0 ? a.wins / played : 0, bestScore: a.bestScore };
  });
  if (versus) {
    rows = rows.filter((r) => r.played >= MIN_GAMES_FOR_VERSUS);
    rows.sort((a, b) => b.wins - a.wins || b.winRate - a.winRate || b.played - a.played);
  } else {
    rows = rows.filter((r) => r.bestScore !== null);
    rows.sort((a, b) => (b.bestScore ?? 0) - (a.bestScore ?? 0) || b.played - a.played);
  }

  const meIndex = rows.findIndex((r) => r.userId === meId);
  return meIndex >= 0 ? meIndex + 1 : null;
}

export async function GET(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const meId = (session.user as any).id as string;
  // 5 分おきの常時監視は 1 分に 1 回にも満たない。leaderboard と同じ上限。
  if (isRateLimited(`my-ranks:${meId}`, 30, 60_000)) {
    return NextResponse.json({ error: "取得回数が多すぎます。少し待ってください" }, { status: 429 });
  }

  // 自分が遊んだゲームだけ集計する（[userId, game] インデックスで安い）。
  const played = await prisma.gameResult.findMany({
    where: { userId: meId },
    select: { game: true },
    distinct: ["game"],
  });
  const playedSet = new Set(played.map((r) => r.game));

  const ranks: Record<string, number | null> = {};
  await Promise.all(
    GAME_KEYS.map(async (game) => {
      if (!playedSet.has(game)) {
        ranks[`${game}:all`] = null;
        ranks[`${game}:week`] = null;
        return;
      }
      const [all, week] = await Promise.all([myRank(game, "all", meId), myRank(game, "week", meId)]);
      ranks[`${game}:all`] = all;
      ranks[`${game}:week`] = week;
    }),
  );
  return NextResponse.json({ ranks });
}
