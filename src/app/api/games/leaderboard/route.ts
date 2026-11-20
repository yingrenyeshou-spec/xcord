import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { GAME_KEYS, type GameKey } from "@/lib/gameStats";
import { isRateLimited } from "@/lib/rateLimit";

// 全体ランキング。GET /api/games/leaderboard?game=<key>&period=week|all
// - 対戦ゲーム (三目並べ・四目並べ・リバーシ・スマッシュ対戦): 勝利数順。
//   同数の場合は勝率、さらにプレイ数で並べる。3 戦未満の人は載せない。
// - ソロゲーム (2048・マインスイーパー・神経衰弱・クリッカー・ソリティア): ベストスコア順
//   (score の最大値。タイム系は負の秒数で保存されているので最大値 = 最速)。
//   リズムゲームは精度 (0〜10000 = 0.00〜100.00%) で保存し、最大値 = 最高精度。
// 上位 20 件 + 自分の順位 (me) を返す。

const VERSUS_GAMES: GameKey[] = ["tictactoe", "connectfour", "reversi", "fighter"];
const SOLO_GAMES: GameKey[] = ["game2048", "minesweeper", "memory", "clicker"];
const MIN_GAMES_FOR_VERSUS = 3;
const TOP_N = 20;

type Entry = {
  userId: string;
  username: string;
  displayName: string;
  avatarUrl: string | null;
  wins: number;
  losses: number;
  draws: number;
  winRate: number;
  bestScore: number | null;
  rank: number;
};

/** 今週の月曜日 0:00 (JST・UTC+9)。サーバーは UTC のため +9 時間ずらして
 * JST での月曜 0:00 を求め、UTC に戻して返す。 */
function startOfWeek(d: Date): Date {
  const JST_OFFSET_MS = 9 * 60 * 60 * 1000;
  const jst = new Date(d.getTime() + JST_OFFSET_MS);
  const day = (jst.getUTCDay() + 6) % 7; // 月曜始まり
  const mondayJstMs = Date.UTC(jst.getUTCFullYear(), jst.getUTCMonth(), jst.getUTCDate() - day, 0, 0, 0, 0);
  return new Date(mondayJstMs - JST_OFFSET_MS);
}

export async function GET(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const meId = (session.user as any).id as string;
  // period=all は gameResult 全行の groupBy + メモリ集計のため、連打されると
  // フルスキャンを繰り返される。ユーザー単位で 1分に30回まで。
  if (isRateLimited(`leaderboard:${meId}`, 30, 60_000)) {
    return NextResponse.json({ error: "取得回数が多すぎます。少し待ってください" }, { status: 429 });
  }
  const { searchParams } = new URL(req.url);
  const game = searchParams.get("game") || "";
  const period = searchParams.get("period") === "week" ? "week" : "all";
  if (!(GAME_KEYS as string[]).includes(game)) {
    return NextResponse.json({ error: "game が不正です" }, { status: 400 });
  }
  const versus = (VERSUS_GAMES as string[]).includes(game);
  const where: any = { game };
  if (period === "week") where.createdAt = { gte: startOfWeek(new Date()) };
  // #18 (2026-11-20): リズムは精度 (0〜10000) で送るようになった。
  // 旧クライアントの raw スコア行 (>10000) は精度と比較できないため集計から除く。
  if (game === "rhythm") where.score = { lte: 10000 };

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
      // score は BigInt 列。double に戻してから比べる (1e60 でも順位付けは正しい)。
      const best = Number(g._max.score);
      cur.bestScore = cur.bestScore === null ? best : Math.max(cur.bestScore, best);
    }
    agg.set(g.userId, cur);
  }

  type Row = { userId: string; wins: number; losses: number; draws: number; played: number; winRate: number; bestScore: number | null };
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
  const meRow = meIndex >= 0 ? rows[meIndex] : null;
  const topIds = rows.slice(0, TOP_N).map((r) => r.userId);
  const ids = meRow && !topIds.includes(meId) ? [...topIds, meId] : topIds;
  const users = await prisma.user.findMany({
    where: { id: { in: ids } },
    select: { id: true, username: true, displayName: true, avatarUrl: true },
  });
  const userMap = new Map(users.map((u) => [u.id, u]));
  const toEntry = (r: Row, rank: number): Entry => {
    const u = userMap.get(r.userId);
    return {
      userId: r.userId,
      username: u?.username ?? "unknown",
      displayName: u?.displayName ?? u?.username ?? "unknown",
      avatarUrl: u?.avatarUrl ?? null,
      wins: r.wins,
      losses: r.losses,
      draws: r.draws,
      winRate: Math.round(r.winRate * 10000) / 10000,
      bestScore: r.bestScore,
      rank,
    };
  };
  const entries = rows.slice(0, TOP_N).map((r, i) => toEntry(r, i + 1));
  const me = meRow ? toEntry(meRow, meIndex + 1) : null;
  return NextResponse.json({ game, period, versus, entries, me });
}
