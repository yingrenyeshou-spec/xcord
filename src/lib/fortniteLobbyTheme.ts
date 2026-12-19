// フォートナイト ロビー背景テーマ（L-12・2026-11-28 21巡）。
// モード別ロビー背景の配色テーブル（2026-12-19：紫青グラデーションを
// 廃止し、空→水平線→草原の景色グラデーションに統一）。画面側は
// このモジュールから背景グラデーションを引く（FortniteLobby.tsx 側で
// selectedMode を渡す配線は画面ラウンドへの申し送り）。
// 従来は FortniteLobby.tsx:585 の getLobbyBackgroundGradient が
// シーズン＋コラボだけで色を決めていた。こちらのモジュールは
// そのシーズン表（同ファイル:571）をそのまま引き継ぎ、モードごとの調整を上乗せする。
// BR（バトルロイヤル）は従来の色をそのまま返す（既存の見た目を変えない）。

/** ロビーのモード（FortniteLobby.tsx の selectedMode に対応）。 */
export type LobbyMode = "br" | "zeroBuild" | "creative" | "duel";

/** モードの表示名（ロビー・設定画面で使う）。 */
export const LOBBY_MODE_LABELS: Record<LobbyMode, string> = {
  br: "バトルロイヤル",
  zeroBuild: "ゼロビルド",
  creative: "クリエイティブ",
  duel: "1v1",
};

/** シーズン名→背景グラデーション（FortniteLobby.tsx:571 の表をそのまま移したもの）。 */
const SEASON_GRADIENTS: Record<string, string> = {
  ストームチェイサー:
    "linear-gradient(180deg, #2c4a72 0%, #9fc3d9 62%, #3f8a3a 100%)",
  トレジャーハンター:
    "linear-gradient(180deg, #2a7fc4 0%, #ffe3ae 62%, #58a83e 100%)",
  ネオンライダー:
    "linear-gradient(180deg, #274b8f 0%, #f7c8d8 62%, #3f9440 100%)",
  フロストフォート:
    "linear-gradient(180deg, #3a86c8 0%, #e6f4fc 62%, #eef6fb 100%)",
  スカイパイレーツ:
    "linear-gradient(180deg, #1f7fc0 0%, #ffd9a8 62%, #4da33c 100%)",
};

/** ワンピースコラボ開催中の背景（FortniteLobby.tsx:569 と同じ値）。 */
export const LOBBY_BACKGROUND_ONEPIECE =
  "linear-gradient(180deg, #1a7fc4 0%, #ffe0b0 62%, #4da33c 100%)";

/** シーズン名が分からないときの既定グラデーション。 */
export const DEFAULT_LOBBY_GRADIENT =
  "linear-gradient(180deg, #1f6fd0 0%, #bfe6f7 62%, #4da33c 100%)";

/** モードごとの背景グラデーション（BR＝従来のシーズン色そのまま）。 */
const MODE_GRADIENTS: Record<LobbyMode, string> = {
  // BR：シーズン色そのまま（getLobbyBackgroundGradientForMode が上書きする）。
  br: "",
  // ゼロビルド：建築なしの軽快なイメージで、明るい空色寄りにする。
  zeroBuild: "linear-gradient(180deg, #1f8fd0 0%, #c8f0e2 62%, #4da33c 100%)",
  // クリエイティブ：創作のイメージで、紫寄りの鮮やかな色にする。
  creative: "linear-gradient(180deg, #3a6fc8 0%, #d8e8f7 62%, #58a83e 100%)",
  // 1v1：対決のイメージで、赤寄りの締まった色にする。
  duel: "linear-gradient(180deg, #2c5a8f 0%, #f7d8c8 62%, #4da33c 100%)",
};

/**
 * シーズン＋コラボだけの背景グラデーション
 * （FortniteLobby.tsx:585 の getLobbyBackgroundGradient と同じ表）。
 * シーズン名が表に無ければ既定色を返す。コラボ中はワンピース色にする。
 */
export function getLobbySeasonGradient(
  seasonName: string,
  isCollabActive: boolean,
): string {
  if (isCollabActive) return LOBBY_BACKGROUND_ONEPIECE;
  return SEASON_GRADIENTS[seasonName] ?? DEFAULT_LOBBY_GRADIENT;
}

/**
 * モード別ロビー背景グラデーション（L-12・21巡）。
 * BR は従来通りシーズン＋コラボの色をそのまま返す。
 * ゼロビルド／クリエイティブ／1v1 はモードごとの固定色を返す。
 * ※モードが増えたら MODE_GRADIENTS に1行足すこと。
 */
export function getLobbyBackgroundGradientForMode(
  mode: LobbyMode,
  seasonName: string,
  isCollabActive: boolean,
): string {
  if (mode === "br") return getLobbySeasonGradient(seasonName, isCollabActive);
  return MODE_GRADIENTS[mode] ?? DEFAULT_LOBBY_GRADIENT;
}
