// クリッカーの裏技・隠し要素 (Team C・2026-11-25)。
// バランスを壊さない小さなものだけ：
//   C1「ラッキーセブン」: 総クリック数がちょうど777に到達した瞬間、1回限り。
//      報酬は「10分ぶんの生産」と「所持金の5%」の小さい方（最低+777）。
//   C2「ゾロ目コンボ」: コンボがちょうど111に到達した瞬間、その連鎖で1回限り。
//      ボーナスはクリック威力×11（=11回ぶん）。回数制限付き・無限化なし。
// 判定は純粋関数に寄せ、Component 側は click() 内から呼ぶだけにする。
// 済フラグはゲームのセーブとは別キー（localStorage）に置き、Save 型を変えない。

/** C1 の済フラグの保存キー（ゲームのセーブとは別キー）。 */
export const CLICKER_SECRET_LUCKY7_KEY = "xcord:clicker:secret:lucky7";
/** C1 が発動する総クリック数。 */
export const LUCKY7_CLICKS = 777;
/** C1 の最低報酬。 */
export const LUCKY7_MIN_REWARD = 777;
/** C2 が発動するコンボ数（ゾロ目）。 */
export const REPEATING_COMBO = 111;
/** C2 のボーナス倍率（クリック威力の何回ぶんか）。 */
export const REPEATING_COMBO_MULT = 11;

/** C1 をすでに受け取ったか（SSR 安全）。 */
export function isLuckySevenClaimed(): boolean {
  try {
    if (typeof localStorage === "undefined") return false;
    return localStorage.getItem(CLICKER_SECRET_LUCKY7_KEY) === "1";
  } catch {
    return false;
  }
}

/** C1 の受け取りを記録する（失敗しても遊べる）。 */
export function markLuckySevenClaimed(): void {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.setItem(CLICKER_SECRET_LUCKY7_KEY, "1");
  } catch {
    // 保存失敗時は無視（ゲームは続行できる）。
  }
}

/**
 * C1 の報酬額。「10分ぶんの生産」と「所持金の5%」の小さい方（最低+777）。
 * 既存の金のボーナス（ラッキー：15分ぶん or 15%）より小さく抑えてある。
 */
export function luckySevenReward(perSecond: number, coins: number): number {
  const fromProd = Math.max(0, perSecond) * 600;
  const fromCoins = Math.max(0, coins) * 0.05;
  return Math.max(LUCKY7_MIN_REWARD, Math.min(fromProd, fromCoins));
}

/** 今回のクリック後の総クリック数で C1 が発動するか。 */
export function checkLuckySeven(totalClicksAfter: number): boolean {
  return totalClicksAfter === LUCKY7_CLICKS && !isLuckySevenClaimed();
}

/** 今回のコンボで C2 が発動するか（連鎖内1回限りの管理は Component 側の ref で行う）。 */
export function checkRepeatingCombo(combo: number): boolean {
  return combo === REPEATING_COMBO;
}

/** C2 のボーナス額（クリック威力×11）。 */
export function repeatingComboBonus(clickPower: number): number {
  return Math.max(0, clickPower) * REPEATING_COMBO_MULT;
}

/** ゲーム内に残すヒント（答えの「777」「111」は書かない）。 */
export const CLICKER_SECRET_HINT =
  "💡 うわさ：7にまつわる数字や、ゾロ目のコンボには、なにかいいことがあるらしい…";
