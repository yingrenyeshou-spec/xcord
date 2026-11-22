// V-T1c: 前試合の KO 数 (本家のセレクト画面の KO スター用。SmashWiki
// 「Character selection screen」: 他プレイヤーから取ったストック数を数える =
// その試合での tally。通算ではないため、試合終了時にその試合の KO 数で
// 上書きする。表示は 1試合1回だけ呼ぶこと)。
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

/** 前試合の KO 数を記録する (その試合の全員分で上書きする。通算ではない)。 */
export function recordMatchKoStars(players: { charId: CharacterId; kos: number }[]): Record<string, number> {
  const map: Record<string, number> = {};
  for (const p of players) {
    if (p.kos > 0) map[p.charId] = Math.floor(p.kos);
  }
  try {
    localStorage.setItem(KO_STARS_KEY, JSON.stringify(map));
  } catch { /* 容量不足時は保存しない */ }
  return map;
}

/** 表示する星の数 (最大 5 個まで。6 個以上は「★×N」で表す)。 */
export function koStarsShown(total: number): number {
  return Math.min(MAX_STARS_SHOWN, Math.max(0, Math.floor(total)));
}
