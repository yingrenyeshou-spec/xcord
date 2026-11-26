// スマブラ（ファイター）の裏技・隠し要素 (Team C・2026-11-25)。
// エンジンの数値・判定には一切触らない。変わるのはキャラ選択の見た目と
// 結果画面の文言だけ。fighterEngine.ts は変更しない。
//   S1「虹色カラー」: キャラセレクトで同じファイターを5回連続クリックすると、
//      9色目の隠しパレット「虹」が解禁される（localStorage に保存）。
//      パレットは canvas filter の色替え（表示のみ）で、試合の性能は不変。
//      未解禁の相手の画面では通常色に見える（paletteOf の剰余で安全に丸まる）。
//   S2「無傷の勝者」: 勝者が一度もダメージを受けずに勝利すると、結果画面に
//      隠し称号を表示するだけ（hud.players[].everDamaged はエンジンが既に持つ値）。

import type { CharPalette } from "./fighterCharacters";

/** S1 の解禁状態の保存キー。 */
export const FIGHTER_RAINBOW_KEY = "xcord:fighter:secret:rainbow";
/** S1 が発動する連続クリック回数。 */
export const FIGHTER_SECRET_TAP_COUNT = 5;
/** S1 の連続クリックの有効時間（ms）。 */
export const FIGHTER_SECRET_TAP_WINDOW_MS = 5000;

/** S1 の隠しパレット（9色目）。main はスウォッチの色、filter は描画の色替え。 */
export const SECRET_PALETTE: CharPalette = {
  name: "虹",
  filter: "saturate(2.4) hue-rotate(40deg) brightness(1.08)",
  main: "#ff5ce1",
};

/** S1 をすでに解禁したか（SSR 安全）。 */
export function isRainbowPaletteUnlocked(): boolean {
  try {
    if (typeof localStorage === "undefined") return false;
    return localStorage.getItem(FIGHTER_RAINBOW_KEY) === "1";
  } catch {
    return false;
  }
}

/** S1 の解禁を記録する（失敗しても遊べる）。 */
export function unlockRainbowPalette(): void {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.setItem(FIGHTER_RAINBOW_KEY, "1");
  } catch {
    // 保存失敗時は無視（ゲームは続行できる）。
  }
}

/** S1 の連続クリックの状態（Component 側の ref で持つ）。 */
export type SecretTapState = { id: string; count: number; at: number } | null;

/**
 * 同じファイターの連続クリックを数える純粋関数。
 * 違うファイター・有効時間切れなら 1 から数え直す。
 * 戻り値の count が FIGHTER_SECRET_TAP_COUNT に達したら解禁。
 */
export function nextSecretTap(
  prev: SecretTapState,
  id: string,
  nowMs: number,
): SecretTapState {
  if (
    prev &&
    prev.id === id &&
    nowMs - prev.at <= FIGHTER_SECRET_TAP_WINDOW_MS
  ) {
    return { id, count: prev.count + 1, at: nowMs };
  }
  return { id, count: 1, at: nowMs };
}

/** S2：勝者が一度もダメージを受けていなければ「無傷の勝者」。 */
export function isPerfectWin(winnerEverDamaged: boolean | undefined): boolean {
  return winnerEverDamaged === false;
}

/** S2 の隠し称号（結果画面にだけ出す）。 */
export const FIGHTER_SECRET_TITLE = "✨ 無傷の勝者";

/** ゲーム内に残すヒント（回数・条件は書かない）。 */
export const FIGHTER_SECRET_HINT =
  "💡 同じファイターを何度も選ぶと、なにかが起こるかも…？";
