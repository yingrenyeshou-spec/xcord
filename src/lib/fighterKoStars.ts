// V-T1c: 通算 KO 数 (本家のセレクト画面の KO スター用)。
// gameStats にはキャラ別 KO の通算がないため、軽量な localStorage カウンタで持つ。
// 試合終了時に勝敗に関係なく両者の KO 数を加算する (1試合1回だけ呼ぶこと)。
// オンラインは onEnd で displayRef の最終スナップショットから読む
// (fighter:end が最終スナップショットより先に届いた場合は最終 KO が 1 個少なく数えることがある)。
import type { CharacterId } from "./fighterCharacters";

const KO_STARS_KEY = "xcord:fighter:ko-stars:v1";
const MAX_STARS_SHOWN = 5;

export function loadKoStars(): Record<string, number> {
  try {
    const raw = localStorage.getItem(KO_STARS_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return {};
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === "number" && Number.isFinite(v) && v > 0) out[k] = Math.floor(v);
    }
    return out;
  } catch {
    return {};
  }
}

export function recordKoStars(p1Char: CharacterId, p1Kos: number, p2Char: CharacterId, p2Kos: number): Record<string, number> {
  const map = loadKoStars();
  if (p1Kos > 0) map[p1Char] = (map[p1Char] ?? 0) + Math.floor(p1Kos);
  if (p2Kos > 0) map[p2Char] = (map[p2Char] ?? 0) + Math.floor(p2Kos);
  try {
    localStorage.setItem(KO_STARS_KEY, JSON.stringify(map));
  } catch { /* 容量不足時は保存しない */ }
  return map;
}

/** 表示する星の数 (最大 5 個まで。6 個以上は「★×N」で表す)。 */
export function koStarsShown(total: number): number {
  return Math.min(MAX_STARS_SHOWN, Math.max(0, Math.floor(total)));
}
