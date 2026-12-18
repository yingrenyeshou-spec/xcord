import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { GAME_KEYS, difficultyReason, isMinesweeperDifficulty, type GameKey, type MinesweeperDifficulty } from "@/lib/gameStats";
import { isRateLimited } from "@/lib/rateLimit";
import { isAllowedPostImageUrl } from "@/lib/imagekitUrl";

// 全体ランキング。GET /api/games/leaderboard?game=<key>&period=week|all&difficulty=easy|normal|hard|all
// - 対戦ゲーム (三目並べ・四目並べ・リバーシ・スマッシュ対戦・卓球・リズム対戦): 勝利数順。
//   同数の場合は勝率、さらにプレイ数で並べる。3 戦未満の人は載せない。
// - ソロゲーム (2048・マインスイーパー・神経衰弱・クリッカー・ソリティア): ベストスコア順
//   (score の最大値。タイム系は負の秒数で保存されているので最大値 = 最速)。
//   リズムゲームは精度 (0〜10000 = 0.00〜100.00%) で保存し、最大値 = 最高精度。
// - difficulty はマインスイーパーのみ (2026-11-26)。GameResult.reason 列の
//   "difficulty:<値>" で絞る。未指定・all は全難易度まとめて集計 (従来どおり)。
//   難易度が無い古い行 (reason が null) は all にだけ含まれ、難易度指定時は出ない。
// 上位 20 件 + 自分の順位 (me) を返す。
// 派生フィールド (2026-11-26 ランキング工夫 Team B。集計ロジックは不変):
// - season: 今週シーズン { id, label, endsAt }。週定義は rankWatch.ts の
//   mondayKeyJST と同じ (JST 月曜 0:00 始まり)。
// - rival: 自分がトップ 20 圏外のときだけ、自分の 1 つ上の順位の Entry。
// - ?friends=1: フレンドだけのランキング (Friendship 両方向 + 自分)。

const VERSUS_GAMES: GameKey[] = ["tictactoe", "connectfour", "reversi", "fighter", "tabletennis", "rhythm-versus"];
const SOLO_GAMES: GameKey[] = ["game2048", "minesweeper", "memory", "clicker"];
const MIN_GAMES_FOR_VERSUS = 3;
const TOP_N = 20;
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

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
  /** 2026-12-18: クリッカーの到達世界 (0=第一の世界..9=第十の世界)。他ゲームは null。 */
  tier: number | null;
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

/** rankWatch.ts の mondayKeyJST と同じ週定義：JST での月曜 0:00 を YYYY-MM-DD で返す。 */
function mondayKeyJST(d: Date = new Date()): string {
  const JST_OFFSET_MS = 9 * 60 * 60 * 1000;
  const jst = new Date(d.getTime() + JST_OFFSET_MS);
  const day = (jst.getUTCDay() + 6) % 7; // 月曜始まり
  const monday = new Date(Date.UTC(jst.getUTCFullYear(), jst.getUTCMonth(), jst.getUTCDate() - day, 0, 0, 0, 0));
  const m = String(monday.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(monday.getUTCDate()).padStart(2, "0");
  return `${monday.getUTCFullYear()}-${m}-${dd}`;
}

/** JST の月曜日に対する ISO 週番号と ISO 週年 (木曜日が属する年)。
 * monday は startOfWeek が返した Date (JST 月曜 0:00 を UTC で表現したもの)。 */
function isoWeekOfMonday(monday: Date): { year: number; week: number } {
  const JST_OFFSET_MS = 9 * 60 * 60 * 1000;
  const jstMonday = new Date(monday.getTime() + JST_OFFSET_MS);
  const y = jstMonday.getUTCFullYear();
  const mo = jstMonday.getUTCMonth();
  const d = jstMonday.getUTCDate();
  const mondayUtcMs = Date.UTC(y, mo, d);
  // 木曜日 (月曜 + 3 日) の年が ISO 週年。
  const thursday = new Date(mondayUtcMs + 3 * 24 * 60 * 60 * 1000);
  const isoYear = thursday.getUTCFullYear();
  // 第 1 週は 1 月 4 日を含む週。その週の月曜日を求める。
  const jan4 = Date.UTC(isoYear, 0, 4);
  const jan4Day = (new Date(jan4).getUTCDay() + 6) % 7; // 月曜始まり
  const week1Monday = jan4 - jan4Day * 24 * 60 * 60 * 1000;
  const week = Math.round((mondayUtcMs - week1Monday) / WEEK_MS) + 1;
  return { year: isoYear, week };
}

/** 今週シーズンの情報。id は月曜日の YYYY-MM-DD、endsAt は次週月曜 0:00 JST の ISO 文字列。 */
function seasonInfo(now: Date): { id: string; label: string; endsAt: string } {
  const monday = startOfWeek(now);
  const { year, week } = isoWeekOfMonday(monday);
  return {
    id: mondayKeyJST(now),
    label: `${year}年 第${week}週`,
    endsAt: new Date(monday.getTime() + WEEK_MS).toISOString(),
  };
}

type GroupedRow = {
  userId: string;
  result: string;
  _count: { _all: number };
  _max: { score: bigint | number | null; tier?: number | null; scoreLog?: number | null };
};

type Agg = { wins: number; losses: number; draws: number; bestScore: number | null; tier: number | null; scoreLog: number | null };
type Row = { userId: string; wins: number; losses: number; draws: number; played: number; winRate: number; bestScore: number | null; tier: number | null; scoreLog: number | null };

/** groupBy 結果をユーザー単位に集計する (既存ロジックそのまま)。 */
function aggregateGrouped(grouped: GroupedRow[]): Map<string, Agg> {
  const agg = new Map<string, Agg>();
  for (const g of grouped) {
    const cur = agg.get(g.userId) ?? { wins: 0, losses: 0, draws: 0, bestScore: null, tier: null, scoreLog: null };
    const n = g._count._all;
    if (g.result === "win") cur.wins += n;
    else if (g.result === "loss") cur.losses += n;
    else if (g.result === "draw") cur.draws += n;
    if (g._max.score !== null && g._max.score !== undefined) {
      // score は BigInt 列。double に戻してから比べる (1e60 でも順位付けは正しい)。
      const best = Number(g._max.score);
      cur.bestScore = cur.bestScore === null ? best : Math.max(cur.bestScore, best);
    }
    if (typeof g._max.tier === "number") {
      cur.tier = cur.tier === null ? g._max.tier : Math.max(cur.tier, g._max.tier);
    }
    if (typeof g._max.scoreLog === "number") {
      cur.scoreLog = cur.scoreLog === null ? g._max.scoreLog : Math.max(cur.scoreLog, g._max.scoreLog);
    }
    agg.set(g.userId, cur);
  }
  return agg;
}

/** 集計済み Map を順位付け済みの行列にする (既存のフィルタ・並べ替えそのまま)。 */
function rowsFromAgg(agg: Map<string, Agg>, versus: boolean, game?: string): Row[] {
  let rows: Row[] = [...agg.entries()].map(([userId, a]) => {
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
      // 2026-12-18: クリッカーは「世界 (tier) が上 → 累計の対数 → 累計コイン」の順。
      // 累計は 9e18 でクランプされて第二の世界以降が同点になっていたため、
      // 世界と対数で正しく位置づける。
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
  return rows;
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
  // 難易度フィルタ (マインスイーパーのみ)。未指定は all = 従来どおり全難易度混合。
  const difficultyParam = searchParams.get("difficulty");
  let difficulty: MinesweeperDifficulty | "all" = "all";
  if (difficultyParam !== null && difficultyParam !== "" && difficultyParam !== "all") {
    if (game !== "minesweeper") {
      return NextResponse.json({ error: "difficulty はマインスイーパーでのみ指定できます" }, { status: 400 });
    }
    if (!isMinesweeperDifficulty(difficultyParam)) {
      return NextResponse.json({ error: "difficulty が不正です (easy / normal / hard / all)" }, { status: 400 });
    }
    difficulty = difficultyParam;
  }
  const versus = (VERSUS_GAMES as string[]).includes(game);
  const friendsOnly = searchParams.get("friends") === "1";
  const now = new Date();
  const monday = startOfWeek(now);
  const season = seasonInfo(now);
  const where: any = { game };
  if (period === "week") where.createdAt = { gte: monday };
  // 難易度指定時は reason 列の "difficulty:<値>" で絞る。all のときは絞らない
  // (難易度なしの古い行も含めて従来どおり集計する)。
  if (game === "minesweeper" && difficulty !== "all") where.reason = difficultyReason(difficulty);
  // #18 (2026-11-20): リズムは精度 (0〜10000) で送るようになった。
  // 旧クライアントの raw スコア行 (>10000) は精度と比較できないため集計から除く。
  if (game === "rhythm") where.score = { lte: 10000 };

  // friends=1: Friendship テーブルの両方向からフレンドを拾う
  // (Friendship は行の存在自体が承認済み。status 列はない。
  //  userAId/userBId は pairIds で正規化済みのため、OR で両方向拾う。
  //  /api/friends と同じ拾い方)。自分は常に対象に含める。
  // フレンド 0 人なら自分だけのリストになる (空にしない)。
  if (friendsOnly) {
    const friendships = await prisma.friendship.findMany({
      where: { OR: [{ userAId: meId }, { userBId: meId }] },
      select: { userAId: true, userBId: true },
    });
    const allowed = new Set<string>([meId]);
    for (const f of friendships) {
      allowed.add(f.userAId === meId ? f.userBId : f.userAId);
    }
    where.userId = { in: [...allowed] };
  }


  // groupBy は対象期間 (period=all なら全期間) の 1 回だけ。
  const grouped = await prisma.gameResult.groupBy({
    by: ["userId", "result"],
    where,
    _count: { _all: true },
    _max: { score: true, tier: true, scoreLog: true },
  });

  const rows = rowsFromAgg(aggregateGrouped(grouped), versus, game);

  const meIndex = rows.findIndex((r) => r.userId === meId);
  const meRow = meIndex >= 0 ? rows[meIndex] : null;
  // rival: 自分がトップ 20 圏外のときだけ、自分の 1 つ上の順位。
  // 圏内 (リスト内に既にいる) とき・me 無しは null。
  const rivalRow = meRow && meIndex >= TOP_N ? rows[meIndex - 1] : null;

  const topIds = rows.slice(0, TOP_N).map((r) => r.userId);
  const ids = new Set<string>(topIds);
  if (meRow && !ids.has(meId)) ids.add(meId);
  if (rivalRow) ids.add(rivalRow.userId);
  const users = await prisma.user.findMany({
    where: { id: { in: [...ids] } },
    select: { id: true, username: true, displayName: true, avatarUrl: true },
  });
  const userMap = new Map(users.map((u) => [u.id, u]));
  const toEntry = (r: Row, rank: number): Entry => {
    const u = userMap.get(r.userId);
    return {
      userId: r.userId,
      username: u?.username ?? "unknown",
      displayName: u?.displayName ?? u?.username ?? "unknown",
      // 2026-12-07 blitz 1741 #6: 許可外ホストのアバター URL をそのまま
      // 返していた (共通 <Avatar> は描画時に弾くが、この API 経由の
      // ローカル描画は素通しだった)。許可外は null にして頭文字表示にする。
      avatarUrl: u?.avatarUrl && isAllowedPostImageUrl(u.avatarUrl) ? u.avatarUrl : null,
      wins: r.wins,
      losses: r.losses,
      draws: r.draws,
      winRate: Math.round(r.winRate * 10000) / 10000,
      bestScore: r.bestScore,
      tier: game === "clicker" ? r.tier : null,
      rank,
    };
  };
  const entries = rows.slice(0, TOP_N).map((r, i) => toEntry(r, i + 1));
  const me = meRow ? toEntry(meRow, meIndex + 1) : null;
  const rival = rivalRow ? toEntry(rivalRow, meIndex) : null;
  // friends はクライアントが keepPreviousData の旧データと現在の絞り込み
  // 条件を照合するために返す。
  const body: Record<string, unknown> = { game, period, difficulty, versus, friends: friendsOnly, entries, me, season, rival };
  return NextResponse.json(body, { headers: { "Cache-Control": "no-store" } });
}
