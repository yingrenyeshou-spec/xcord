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
/** 連続失敗時のバックオフ上限 (ms)。1 時間。これ以上は間隔を延ばさない。 */
export const RANK_WATCH_MAX_BACKOFF_MS = 60 * 60 * 1000;
/** 401 (未ログイン) を受けたあと、ポーリングを止める期間 (ms)。30 分。
 * ログアウト中に 5 分おきに 401 を叩き続けないための抑制。再ログインは
 * 通常ページの再読み込みを伴うため、モジュール状態はそこで消える。 */
export const RANK_WATCH_SESSION_MISSING_COOLDOWN_MS = 30 * 60 * 1000;

/** 連続失敗回数。成功で 0 に戻る。 */
let consecutiveFailures = 0;
/** 401 を受けた時刻 + 抑制期間 (ms)。この時刻まではポーリングしない。 */
let sessionMissingUntilMs = 0;

/** 連続失敗回数に応じた次回までの待ち時間 (ms)。失敗するたびに 2 倍
 * (5分 → 10分 → 20分 → …、上限 1 時間)。成功で 5 分に戻る。 */
export function pollBackoffMs(): number {
  if (consecutiveFailures <= 0) return RANK_WATCH_INTERVAL_MS;
  return Math.min(RANK_WATCH_INTERVAL_MS * 2 ** consecutiveFailures, RANK_WATCH_MAX_BACKOFF_MS);
}

/** 失敗を 1 回数える (バックオフ用)。401 はセッション無しの抑制で別扱いのため数えない。 */
function noteFailure(): void {
  consecutiveFailures += 1;
}

/** プローブ・再ログイン時用に監視状態を初期化する。 */
export function resetRankWatchdogState(): void {
  consecutiveFailures = 0;
  sessionMissingUntilMs = 0;
}

/** ポーリングしてよいか：表示中のタブでオンラインのときだけ。前回から間隔が空いたときだけ。
 * 連続失敗中はバックオフした間隔が空くまで待つ。401 を受けた直後は
 * セッション無しとみなし、抑制期間が明けるまでポーリングしない。 */
export function shouldPollTick(lastTickMs: number, nowMs: number, visible: boolean, online: boolean): boolean {
  if (!visible || !online) return false;
  if (!Number.isFinite(nowMs) || !Number.isFinite(lastTickMs)) return false;
  if (nowMs < sessionMissingUntilMs) return false;
  return nowMs - lastTickMs >= pollBackoffMs();
}

export type MyRanks = Record<string, number | null>;

/** /api/games/my-ranks を 1 回呼んでチェックする。
 * 失敗時は [] を返すが、無言では飲み込まない。通信エラー・非 OK・JSON
 * エラーはすべて console.warn に残し、連続失敗時は次回のポーリングを
 * バックオフする。401 (未ログイン) はセッション無しとみなし、30 分間
 * ポーリングしない (ログアウト中の 401 連打を止める)。 */
export async function pollOnce(fetchFn: typeof fetch, now: Date = new Date()): Promise<RankDrop[]> {
  if (now.getTime() < sessionMissingUntilMs) return [];
  let res: Response;
  try {
    res = await fetchFn("/api/games/my-ranks", { credentials: "same-origin" });
  } catch (err) {
    noteFailure();
    console.warn("[rankWatchdog] /api/games/my-ranks の取得に失敗しました (通信エラー)。次回はバックオフして再試行します。", err);
    return [];
  }
  if (!res.ok) {
    if (res.status === 401) {
      // 未ログイン: 401 を 5 分おきに叩き続けないよう 30 分抑制する。
      // 失敗回数には数えない (ログインすれば直る一時的な状態のため)。
      sessionMissingUntilMs = now.getTime() + RANK_WATCH_SESSION_MISSING_COOLDOWN_MS;
      console.warn("[rankWatchdog] /api/games/my-ranks が 401 (未ログイン) のため、30 分間ポーリングしません。");
      return [];
    }
    noteFailure();
    console.warn(`[rankWatchdog] /api/games/my-ranks が HTTP ${res.status} を返しました。次回はバックオフして再試行します。`);
    return [];
  }
  let data: unknown;
  try {
    data = await res.json();
  } catch (err) {
    noteFailure();
    console.warn("[rankWatchdog] /api/games/my-ranks の応答を JSON として読めませんでした。次回はバックオフして再試行します。", err);
    return [];
  }
  consecutiveFailures = 0;
  const ranks = (data as { ranks?: MyRanks } | null)?.ranks;
  return checkRanks(ranks, now);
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
