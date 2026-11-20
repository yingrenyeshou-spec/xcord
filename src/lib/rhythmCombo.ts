// リズムゲームの最長コンボ記録バナー。
// 曲ごと・難易度ごとのベストコンボは localStorage に保存し (rhythmCharts.ts)、
// プレイ中に過去のベストを超えた瞬間にバナー基盤 (bannerBus・TopBannerCenter)
// で知らせる。文面・表示時間はランキング抜かれバナー (rankWatch.ts) と
// 同じ方式 (タグ付き・kind "notification"・タップで /games へ)。
import { pushBanner, type BannerItemInput } from "./bannerBus";
import type { RhythmDifficulty } from "./rhythmCharts";

/** 最長コンボバナーの表示時間 (ms)。プレイ中でも読めるよう抜かれバナー (1秒) より長め。 */
export const RHYTHM_COMBO_BANNER_MS = 2500;

/** 最長コンボ更新バナーの文面 (純粋関数。プローブで検証する)。 */
export function buildComboRecordBanner(
  songId: string,
  difficulty: RhythmDifficulty,
  songTitle: string,
  combo: number,
  prevBest: number,
): BannerItemInput {
  return {
    tag: `rhythm-combo:${songId}:${difficulty}`,
    kind: "notification",
    title: "🎵 リズムゲーム 最長コンボ",
    text: `「${songTitle}」最長コンボ更新！${combo}コンボ（これまでのベスト ${prevBest}コンボ）`,
    href: "/games",
    dismissMs: RHYTHM_COMBO_BANNER_MS,
  };
}

/** プレイ中に過去のベストを超えたらバナーを出す (1プレイで1回だけ呼ぶこと)。 */
export function notifyComboRecord(
  songId: string,
  difficulty: RhythmDifficulty,
  songTitle: string,
  combo: number,
  prevBest: number,
): void {
  pushBanner(buildComboRecordBanner(songId, difficulty, songTitle, combo, prevBest));
}
