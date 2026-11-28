// フォートナイト ロビー背景テーマ（L-12・2026-11-28 21巡）。
// モード別ロビー背景の配色テーブル。画面側（FortniteLobby.tsx）は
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
    "linear-gradient(160deg, #3b2d5e 0%, #0b1622 55%, #5e2d5e 100%)",
  トレジャーハンター:
    "linear-gradient(160deg, #6b4d1b 0%, #0b1622 55%, #8a6d1b 100%)",
  ネオンライダー:
    "linear-gradient(160deg, #1b2a6b 0%, #0b1622 55%, #c2188b 100%)",
  フロストフォート:
    "linear-gradient(160deg, #2a6b8f 0%, #0b2233 55%, #bfe8ff 130%)",
  スカイパイレーツ:
    "linear-gradient(160deg, #1b6b8f 0%, #0b2233 50%, #ff9a3d 130%)",
};

/** ワンピースコラボ開催中の背景（FortniteLobby.tsx:569 と同じ値）。 */
export const LOBBY_BACKGROUND_ONEPIECE =
  "linear-gradient(160deg, #0e4d8f 0%, #0b3a6b 45%, #ff7a1a 130%)";

/** シーズン名が分からないときの既定グラデーション。 */
export const DEFAULT_LOBBY_GRADIENT =
  "linear-gradient(160deg, #1b3a6b 0%, #0b1622 60%, #3b1d5e 100%)";

/** モードごとの背景グラデーション（BR＝従来のシーズン色そのまま）。 */
const MODE_GRADIENTS: Record<LobbyMode, string> = {
  // BR：シーズン色そのまま（getLobbyBackgroundGradientForMode が上書きする）。
  br: "",
  // ゼロビルド：建築なしの軽快なイメージで、明るい空色寄りにする。
  zeroBuild: "linear-gradient(160deg, #2e7d6b 0%, #0b1622 55%, #1b5e6b 100%)",
  // クリエイティブ：創作のイメージで、紫寄りの鮮やかな色にする。
  creative: "linear-gradient(160deg, #6b2e8a 0%, #0b1622 55%, #2e1a5e 100%)",
  // 1v1：対決のイメージで、赤寄りの締まった色にする。
  duel: "linear-gradient(160deg, #8a1b2e 0%, #0b1622 55%, #4a1020 100%)",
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
