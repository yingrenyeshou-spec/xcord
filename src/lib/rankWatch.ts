// ランキングで順位を抜かれたときの 1 秒バナー通知。
// 検出はリーダーボード表示時に行う（/api/games/leaderboard の me.rank）。
// 前回見た順位を localStorage に保存しておき、今回の順位が悪化していたら
// 「抜かれた」として 1 秒だけバナーを出す。順位が上がった・変わらない・
// 初めて見る（保存なし）・圏外（me なし）のときは出さない。
// 期間 week は毎週月曜にリセットされるため、保存キーを週ごとに分ける。
// 検出・保存はローカルのみで、追加の API 呼び出しやポーリングはしない
// （リーダーボードの取得に便乗するため重くならない）。

import { pushBanner, type BannerItemInput } from "./bannerBus";
import { GAME_LABELS, type GameKey } from "./gameStats";

/** 抜かれバナーの表示時間 (ms)。ユーザー要望「1秒だけ」。 */
export const RANK_OVERTAKEN_BANNER_MS = 1000;

export const RANK_PREV_STORAGE_KEY = "xcord.rankprev.v1";

export type RankPeriod = "week" | "all";

export type RankDrop = { prev: number; cur: number };

/** サーバー側 startOfWeek と同じ定義：JST での月曜 0:00 を YYYY-MM-DD で返す。 */
export function mondayKeyJST(d: Date = new Date()): string {
  const JST_OFFSET_MS = 9 * 60 * 60 * 1000;
  const jst = new Date(d.getTime() + JST_OFFSET_MS);
  const day = (jst.getUTCDay() + 6) % 7; // 月曜始まり
  const monday = new Date(Date.UTC(jst.getUTCFullYear(), jst.getUTCMonth(), jst.getUTCDate() - day, 0, 0, 0, 0));
  const m = String(monday.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(monday.getUTCDate()).padStart(2, "0");
  return `${monday.getUTCFullYear()}-${m}-${dd}`;
}

/** 前回順位の保存キー。week は週ごとに分ける（週が変われば比較しない）。 */
export function rankStorageKey(game: GameKey, period: RankPeriod, now: Date = new Date()): string {
  return period === "week" ? `${game}:week:${mondayKeyJST(now)}` : `${game}:all`;
}

/** 純粋判定：前回より順位が上がった（数字が減った）ときだけ { prev, cur } を返す。
 * ランキング工夫ラウンド (2026-11-26 Team A) の順位アップお祝い用。
 * 初見 (prev null)・圏外・変わらない・悪化時は null。 */
export type RankUp = { prev: number; cur: number };
export function detectRankUp(prev: number | null, cur: number | null): RankUp | null {
  if (prev === null || prev === undefined || cur === null || cur === undefined) return null;
  if (!Number.isFinite(prev) || !Number.isFinite(cur)) return null;
  if (prev <= 0 || cur <= 0) return null; // 順位は 1 始まり。0 以下は不正値
  if (cur >= prev) return null;
  return { prev, cur };
}

/** 純粋判定：前回より順位が悪化（数字が増えた）したときだけ RankDrop を返す。 */
export function detectRankDrop(prev: number | null, cur: number | null): RankDrop | null {
  if (prev === null || prev === undefined || cur === null || cur === undefined) return null;
  if (!Number.isFinite(prev) || !Number.isFinite(cur)) return null;
  if (prev <= 0 || cur <= 0) return null; // 順位は 1 始まり。0 以下は不正値
  if (cur <= prev) return null;
  return { prev, cur };
}

// ---- 前回順位の保存（localStorage。使えない環境ではメモリに退避） ----

let memoryRanks: Record<string, number> = {};

export function loadPrevRanks(): Record<string, number> {
  if (typeof window === "undefined") return { ...memoryRanks };
  try {
    const text = window.localStorage.getItem(RANK_PREV_STORAGE_KEY);
    if (!text) return { ...memoryRanks };
    const parsed: unknown = JSON.parse(text);
    if (!parsed || typeof parsed !== "object") return {};
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === "number" && Number.isFinite(v) && v > 0) out[k] = Math.floor(v);
    }
    return out;
  } catch {
    return { ...memoryRanks };
  }
}

export function savePrevRank(key: string, rank: number): void {
  memoryRanks[key] = rank;
  if (typeof window === "undefined") return;
  try {
    const all = loadPrevRanks();
    all[key] = rank;
    window.localStorage.setItem(RANK_PREV_STORAGE_KEY, JSON.stringify(all));
  } catch {
    /* 保存できなくても通知自体は動く */
  }
}

/** 抜かれバナーの文面（純粋関数。プローブで検証する）。 */
export function buildRankOvertakenBanner(
  game: GameKey,
  period: RankPeriod,
  drop: RankDrop,
  now: Date = new Date(),
): BannerItemInput {
  return {
    tag: `rank-overtaken:${rankStorageKey(game, period, now)}`,
    kind: "notification",
    title: `🏆 ${GAME_LABELS[game]} ランキング`,
    text: `ランキングで抜かれたよ！${drop.prev}位→${drop.cur}位`,
    href: "/games",
    dismissMs: RANK_OVERTAKEN_BANNER_MS,
  };
}

/**
 * リーダーボード表示時に呼ぶ。me.rank を前回保存した順位と比べ、
 * 悪化していたら 1 秒バナーを出して、今回の順位を保存する。
 * me.rank が無い（圏外）のときは何もしない（保存もしない）。
 * 戻り値は検出した抜かれ（無ければ null）。
 */
export function watchLeaderboardRank(
  game: GameKey,
  period: RankPeriod,
  meRank: number | null | undefined,
  now: Date = new Date(),
): RankDrop | null {
  if (meRank === null || meRank === undefined || !Number.isFinite(meRank) || meRank <= 0) return null;
  const cur = Math.floor(meRank);
  const key = rankStorageKey(game, period, now);
  const prev = loadPrevRanks()[key] ?? null;
  const drop = detectRankDrop(prev, cur);
  savePrevRank(key, cur);
  if (drop) pushBanner(buildRankOvertakenBanner(game, period, drop, now));
  return drop;
}
