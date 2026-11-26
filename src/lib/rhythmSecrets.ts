// リズムゲームの裏技・隠し要素 (Team C・2026-11-25)。
// 譜面の同期・難易度・判定には一切触らない。変わるのは見た目と結果画面の文言だけ。
//   R1「レインボーモード」: 選曲画面で隠しコマンド（↑↑↓↓←→←→BA）を入力すると解禁。
//      プレイ中の判定ポップアップの文字が虹色に光るだけ（判定・同期は不変）。
//      解禁状態は localStorage に保存し、次回以降も使える。
//   R2「虹の奏者」: ALL PERFECT の結果画面に隠し称号を表示するだけ（スコア・記録は不変）。
//      FULL COMBO の結果画面には「ALL PERFECTを取ると、なにかが起こるらしい」と
//      ヒントだけ出す。

/** R1 の解禁状態の保存キー。 */
export const RHYTHM_RAINBOW_KEY = "xcord:rhythm:rainbow";

/**
 * R1 の隠しコマンド（コナミ風）。e.key の値をそのまま並べたもの。
 * 選曲画面（phase === "select"）でだけ受け付ける。
 */
export const RHYTHM_SECRET_SEQUENCE: readonly string[] = [
  "ArrowUp",
  "ArrowUp",
  "ArrowDown",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "ArrowLeft",
  "ArrowRight",
  "b",
  "a",
];

/** R1 をすでに解禁したか（SSR 安全）。 */
export function isRainbowUnlocked(): boolean {
  try {
    if (typeof localStorage === "undefined") return false;
    return localStorage.getItem(RHYTHM_RAINBOW_KEY) === "1";
  } catch {
    return false;
  }
}

/** R1 の解禁を記録する（失敗しても遊べる）。 */
export function unlockRainbow(): void {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.setItem(RHYTHM_RAINBOW_KEY, "1");
  } catch {
    // 保存失敗時は無視（ゲームは続行できる）。
  }
}

/**
 * 直近のキー入力列が隠しコマンドと一致するか。
 * keys は直近 RHYTHM_SECRET_SEQUENCE.length 件までの e.key 列。
 */
export function matchSecretSequence(keys: readonly string[]): boolean {
  const seq = RHYTHM_SECRET_SEQUENCE;
  if (keys.length < seq.length) return false;
  const tail = keys.slice(keys.length - seq.length);
  for (let i = 0; i < seq.length; i++) {
    if (tail[i] !== seq[i]) return false;
  }
  return true;
}

/** R1 解禁中の判定ポップアップの色（時刻で色相が回る虹色。見た目だけ）。 */
export function rainbowJudgeColor(nowMs: number): string {
  const hue = Math.floor(nowMs / 8) % 360;
  return `hsl(${hue} 100% 65%)`;
}

/** R2 の隠し称号（ALL PERFECT の結果画面にだけ出す）。 */
export const RHYTHM_SECRET_TITLE = "🌈 虹の奏者";
export const RHYTHM_SECRET_TITLE_DESC = "虹色に輝く、真の職人だけの称号";

/** ゲーム内に残すヒント（コマンドの内容は書かない）。 */
export const RHYTHM_SECRET_HINT =
  "💡 どこかに隠しコマンドがあるらしい。矢印キーの動きに注目…";
/** FULL COMBO 時に出す、R2 へのヒント（答えは書かない）。 */
export const RHYTHM_FULLCOMBO_HINT = "…ALL PERFECTを取ると、なにかが起こるらしい";
