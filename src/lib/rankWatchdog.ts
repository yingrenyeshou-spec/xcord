// ランキング抜かれ通知の常時監視（ポーリング）のロジック。
// RankWatchdog コンポーネントが 5 分おきに /api/games/my-ranks を 1 回呼び、
// 返ってきた自分の順位を watchLeaderboardRank に通す（前回順位との比較・
// 保存・抜かれ時の 1 秒バナーは既存の rankWatch.ts に任せるため、
// このファイルは「いつ確認するか」と「応答のさばき」だけを持つ）。

import { GAME_KEYS, type GameKey } from "./gameStats";
import { watchLeaderboardRank, type RankDrop, type RankPeriod } from "./rankWatch";

/** 常時監視のポーリング間隔 (ms)。5 分。順位はゆっくりしか動かないため。 */
export const RANK_WATCH_INTERVAL_MS = 5 * 60 * 1000;
/** 初回チェックまでの遅延 (ms)。ページ表示直後の負荷を避ける。 */
export const RANK_WATCH_FIRST_DELAY_MS = 30 * 1000;

export type MyRanks = Record<string, number | null>;

/** ポーリングしてよいか：表示中のタブでオンラインのときだけ。前回から間隔が空いたときだけ。 */
export function shouldPollTick(lastTickMs: number, nowMs: number, visible: boolean, online: boolean): boolean {
  if (!visible || !online) return false;
  if (!Number.isFinite(nowMs) || !Number.isFinite(lastTickMs)) return false;
  return nowMs - lastTickMs >= RANK_WATCH_INTERVAL_MS;
}

/** "game:period" キーを分解する。不正なキーは null（無視する）。 */
export function parseRankKey(key: string): { game: GameKey; period: RankPeriod } | null {
  const i = key.lastIndexOf(":");
  if (i <= 0) return null;
  const game = key.slice(0, i);
  const period = key.slice(i + 1);
  if (!(GAME_KEYS as string[]).includes(game)) return null;
  if (period !== "week" && period !== "all") return null;
  return { game: game as GameKey, period };
}

/**
 * my-ranks の応答を全ゲーム分チェックし、検出した抜かれを返す。
 * 順位が変わらない・上がった・圏外（null）のときは何もしない。
 * 検出も保存も watchLeaderboardRank に任せるため、リーダーボード表示時と
 * 常時監視で前回順位の保存を共有する（二重に出ない）。
 */
export function checkRanks(ranks: MyRanks | null | undefined, now: Date = new Date()): RankDrop[] {
  if (!ranks || typeof ranks !== "object") return [];
  const drops: RankDrop[] = [];
  for (const [key, rank] of Object.entries(ranks)) {
    const parsed = parseRankKey(key);
    if (!parsed) continue;
    const drop = watchLeaderboardRank(parsed.game, parsed.period, rank, now);
    if (drop) drops.push(drop);
  }
  return drops;
}

/** /api/games/my-ranks を 1 回呼んでチェックする。失敗時は静かに [] を返す。 */
export async function pollOnce(fetchFn: typeof fetch, now: Date = new Date()): Promise<RankDrop[]> {
  let res: Response;
  try {
    res = await fetchFn("/api/games/my-ranks", { credentials: "same-origin" });
  } catch {
    return [];
  }
  if (!res.ok) return [];
  let data: unknown;
  try {
    data = await res.json();
  } catch {
    return [];
  }
  const ranks = (data as { ranks?: MyRanks } | null)?.ranks;
  return checkRanks(ranks, now);
}
