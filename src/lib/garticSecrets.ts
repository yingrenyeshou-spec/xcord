// Gartic Phone 風・伝言ゲームの裏技・隠し要素 (Team C・2026-11-25)。
// スコア・進行・マルチプレイの同期には一切触らない。変わるのは見た目と文言だけ。
//   G1「黄金のお題」: お題テキストにキラキラした言葉（黄金／金色／ゴールデン等）が
//      含まれていると、提出時にローカルで「✨ 隠しワード発見！」と表示するだけ。
//      スコア・お題の扱いは不変（他のプレイヤーには何も変わらない）。
//   G2「★スタンプ」: 描画中に G キーを押すと、キャンバス中央に金色の★スタンプを
//      1ターンに1回だけ押せる（通常のストロークとして追加されるため、元に戻す・
//      提出・保存の扱いは他の線とまったく同じ）。

/** G1 の隠しワード（お題テキストにいずれかが含まれれば発動）。 */
export const GARTIC_GOLDEN_WORDS: readonly string[] = [
  "黄金",
  "金色",
  "ゴールデン",
  "きんいろ",
  "金ピカ",
];

/** お題テキストが隠しワードを含むか。 */
export function isGoldenPrompt(text: string): boolean {
  if (!text) return false;
  return GARTIC_GOLDEN_WORDS.some((w) => text.includes(w));
}

/** G1 発動時のローカル表示文言。 */
export const GARTIC_GOLDEN_TOAST = "✨ 隠しワード発見！ このお題は金色に輝くよ";

/** G1 のヒント（どの言葉かは書かない）。 */
export const GARTIC_SECRET_HINT =
  "💡 お題にキラキラした言葉を入れると、なにかが起こるかも…？";

/** G2 のスタンプの色（金色）。 */
export const GARTIC_STAMP_COLOR = "#FFD54F";
/** G2 のスタンプの線の太さ。 */
export const GARTIC_STAMP_WIDTH = 7;
/** G2 のスタンプの外側の半径（px）。 */
export const GARTIC_STAMP_OUTER_R = 60;
/** G2 のスタンプの内側の半径（px）。 */
export const GARTIC_STAMP_INNER_R = 25;

/**
 * G2 の★スタンプの頂点列（中心 cx, cy、五芒星の外側・内側を交互に10点＋始点で閉じる）。
 * DrawingCanvas の Stroke（points のポリライン）としてそのまま使える。
 */
export function starStampPoints(
  cx: number,
  cy: number,
  rOuter: number = GARTIC_STAMP_OUTER_R,
  rInner: number = GARTIC_STAMP_INNER_R,
): { x: number; y: number }[] {
  const pts: { x: number; y: number }[] = [];
  for (let i = 0; i < 10; i++) {
    const r = i % 2 === 0 ? rOuter : rInner;
    // 頂点を真上から始める（-90度）。外・内を交互に置く。
    const ang = -Math.PI / 2 + (i * Math.PI) / 5;
    pts.push({
      x: Math.round(cx + r * Math.cos(ang)),
      y: Math.round(cy + r * Math.sin(ang)),
    });
  }
  // 始点に戻して星を閉じる。
  pts.push({ ...pts[0]! });
  return pts;
}

/** G2 発動時のショートカット一覧の表示（答えは「？？？」のまま）。 */
export const GARTIC_STAMP_SHORTCUT_LABEL = "G ？？？";
