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
// ソロはベストスコア順）。全ゲーム分を 2 回の groupBy (all / week) で取り、
// 順位はメモリで出す (#19 2026-11-20。旧版はゲーム×期間で最大 26 回の
// groupBy を走らせていた)。

const VERSUS_GAMES: GameKey[] = ["tictactoe", "connectfour", "reversi", "fighter", "tabletennis", "rhythm-versus"];
const MIN_GAMES_FOR_VERSUS = 3;

/** 今週の月曜日 0:00 (JST・UTC+9)。leaderboard ルートと同じ定義。 */
function startOfWeek(d: Date): Date {
  const JST_OFFSET_MS = 9 * 60 * 60 * 1000;
  const jst = new Date(d.getTime() + JST_OFFSET_MS);
  const day = (jst.getUTCDay() + 6) % 7; // 月曜始まり
  const mondayJstMs = Date.UTC(jst.getUTCFullYear(), jst.getUTCMonth(), jst.getUTCDate() - day, 0, 0, 0, 0);
  return new Date(mondayJstMs - JST_OFFSET_MS);
}

type Row = { userId: string; wins: number; losses: number; draws: number; played: number; winRate: number; bestScore: number | null; tier: number | null; scoreLog: number | null };

type GroupedRow = {
  userId: string;
  game: string;
  result: string;
  _count: { _all: number };
  _max: { score: bigint | null; tier?: number | null; scoreLog?: number | null };
};

/** 全ゲーム分の集計を 1 回の groupBy で取る (#19 2026-11-20)。
 * リズムの旧 raw スコア行 (>10000) は集計から除く (#18)。 */
async function loadGrouped(period: "week" | "all") {
  const where: any = {};
  if (period === "week") where.createdAt = { gte: startOfWeek(new Date()) };
  where.OR = [{ game: { not: "rhythm" } }, { game: "rhythm", score: { lte: 10000 } }];
  const rows = await prisma.gameResult.groupBy({
    by: ["userId", "game", "result"],
    where,
    _count: { _all: true },
    _max: { score: true, tier: true, scoreLog: true },
  });
  return rows as unknown as GroupedRow[];
}

/** groupBy 結果からゲームごとの自分の順位をメモリで出す
 * (leaderboard ルートと同じ集計・並べ替え)。圏外・未プレイは null。 */
function ranksFromGrouped(grouped: GroupedRow[], meId: string): Record<string, number | null> {
  const byGame = new Map<string, Map<string, { wins: number; losses: number; draws: number; bestScore: number | null; tier: number | null; scoreLog: number | null }>>();
  for (const g of grouped) {
    let users = byGame.get(g.game);
    if (!users) {
      users = new Map();
      byGame.set(g.game, users);
    }
    const cur = users.get(g.userId) ?? { wins: 0, losses: 0, draws: 0, bestScore: null, tier: null, scoreLog: null };
    const n = g._count._all;
    if (g.result === "win") cur.wins += n;
    else if (g.result === "loss") cur.losses += n;
    else if (g.result === "draw") cur.draws += n;
    if (g._max.score !== null && g._max.score !== undefined) {
      const best = Number(g._max.score);
      cur.bestScore = cur.bestScore === null ? best : Math.max(cur.bestScore, best);
    }
    if (typeof g._max.tier === "number") {
      cur.tier = cur.tier === null ? g._max.tier : Math.max(cur.tier, g._max.tier);
    }
    if (typeof g._max.scoreLog === "number") {
      cur.scoreLog = cur.scoreLog === null ? g._max.scoreLog : Math.max(cur.scoreLog, g._max.scoreLog);
    }
    users.set(g.userId, cur);
  }

  const out: Record<string, number | null> = {};
  for (const game of GAME_KEYS) {
    const versus = (VERSUS_GAMES as string[]).includes(game);
    const users = byGame.get(game);
    let rank: number | null = null;
    if (users) {
      let rows: Row[] = [...users.entries()].map(([userId, a]) => {
        const played = a.wins + a.losses + a.draws;
        return { userId, wins: a.wins, losses: a.losses, draws: a.draws, played, winRate: played > 0 ? a.wins / played : 0, bestScore: a.bestScore, tier: a.tier, scoreLog: a.scoreLog };
      });
      if (versus) {
        rows = rows.filter((r) => r.played >= MIN_GAMES_FOR_VERSUS);
        // 2026-12-11 日次スイープ #3: 対戦ソートにも userId 順の最終キーを付ける
    // (ソロ側と同じ)。無ければ同点の順位がリクエストごとに揺れる。
    rows.sort((a, b) => b.wins - a.wins || b.winRate - a.winRate || b.played - a.played || (a.userId < b.userId ? -1 : a.userId > b.userId ? 1 : 0));
      } else {
        rows = rows.filter((r) => r.bestScore !== null);
        // #21 (2026-11-27): ソロのタイブレークは played 降順をやめ勝利数順にする。
        // played は敗北でも増えるため、同点のライバルが遊ぶだけで抜いてしまい
        // 偽の「抜かれた」通知を量産していた。勝利数も同じなら userId 順で固定し、
        // プレイ回数では順位が動かないようにする。
        if (game === "clicker") {
          // 2026-12-18: leaderboard と同じく 世界→累計の対数→累計コインの順。
          rows.sort((a, b) =>
            (b.tier ?? 0) - (a.tier ?? 0) ||
            (b.scoreLog ?? 0) - (a.scoreLog ?? 0) ||
            (b.bestScore ?? 0) - (a.bestScore ?? 0) ||
            b.wins - a.wins ||
            (a.userId < b.userId ? -1 : a.userId > b.userId ? 1 : 0));
        } else {
          rows.sort((a, b) => (b.bestScore ?? 0) - (a.bestScore ?? 0) || b.wins - a.wins || (a.userId < b.userId ? -1 : a.userId > b.userId ? 1 : 0));
        }
      }
      const meIndex = rows.findIndex((r) => r.userId === meId);
      rank = meIndex >= 0 ? meIndex + 1 : null;
    }
    out[game] = rank;
  }
  return out;
}

export async function GET(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const meId = (session.user as any).id as string;
  // 5 分おきの常時監視は 1 分に 1 回にも満たない。leaderboard と同じ上限。
  if (isRateLimited(`my-ranks:${meId}`, 30, 60_000)) {
    return NextResponse.json({ error: "取得回数が多すぎます。少し待ってください" }, { status: 429 });
  }

  // 全ゲーム分を 2 回の groupBy (all / week) で取り、順位はメモリで出す。
  // 旧版はゲーム×期間で最大 26 回の groupBy を走らせていた (#19)。
  const [allGrouped, weekGrouped] = await Promise.all([loadGrouped("all"), loadGrouped("week")]);
  const allRanks = ranksFromGrouped(allGrouped, meId);
  const weekRanks = ranksFromGrouped(weekGrouped, meId);
  const ranks: Record<string, number | null> = {};
  for (const game of GAME_KEYS) {
    ranks[`${game}:all`] = allRanks[game] ?? null;
    ranks[`${game}:week`] = weekRanks[game] ?? null;
  }
  return NextResponse.json({ ranks }, { headers: { "Cache-Control": "no-store" } });
}
