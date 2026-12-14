// V-2911-NEW232/233: 表示色の決定を一元化する (シールド・マーカー・
// メーター・レーダー・火花・復活台・ルーペ・勝利時の色染めで共通)。
// 優先順位は CPU 灰色 > チーム色 > ポート色。
// - CPU 灰色: 本家 Shield 頁 (CPU は灰)。チーム戦でも CPU 識別を優先する
//   (VS画面の既存の扱いと整合。チーム戦 CPU の淡色の色値は頁にない)。
// - チーム色: Shield / Radar / Damage meter 頁 (チーム戦ではチーム色。
//   R-NEW287 でメーターも裏付け済み)。
/** CPU の表示色。 */
export const CPU_GRAY = "#9ca3af";
/** チーム色 (赤・青・緑・黄)。TEAM_BADGE と同じ並び。 */
export const TEAM_COLORS: readonly string[] = ["#ef4444", "#3b82f6", "#22c55e", "#eab308"];

export function fighterDisplayColor(
  colors: readonly string[],
  slotIndex: number,
  isCpu: boolean,
  team = -1,
  teamMode = false,
): string {
  if (isCpu) return CPU_GRAY;
  if (teamMode && team >= 0) return TEAM_COLORS[team] ?? colors[slotIndex] ?? CPU_GRAY;
  return colors[slotIndex] ?? CPU_GRAY;
}
