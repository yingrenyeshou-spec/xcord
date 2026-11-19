// Mrs. GREEN APPLE の曲一覧 (原曲音源のみ。シンセデータは無い)。
// アルバム『POPS』(2026-09-30) 収録「シンデレラ」。BPM 135 は公開の分析で確認。
// キーは実音声からの推定。曲 id は "mrs-green-apple-<曲名>"。
// 音源ファイルは public/mrs-green-apple-audio/<曲名>.opus.b64。
import type { IllitSong } from "./illitBgm";

function s(
  id: string,
  title: string,
  album: string,
  year: number,
  key: string,
  bpm: number,
  durationSec?: number,
  audioFile?: string,
  cover?: string,
  audioParts?: number,
): IllitSong {
  return {
    id,
    title,
    album,
    year,
    key,
    bpm,
    durationSec,
    // シンセデータ無し (原曲オンリー)。空配列のままにしておくこと
    // (illitBgm.ts のプレイヤーは melody が空の曲をシンセで鳴らさない)。
    melody: [],
    harmony: [],
    bass: [],
    drums: [],
    // 原曲は 1 回通しで再生し、サビだけのループはしない (Magnetic と同じ)。
    loopsPerSong: 1,
    ...(audioFile ? { audioFile } : {}),
    ...(cover ? { cover } : {}),
    ...(audioParts ? { audioParts } : {}),
  };
}

export const MRS_GREEN_APPLE_SONGS: IllitSong[] = [
  s("mrs-green-apple-cinderella", "シンデレラ", "POPS", 2026, "E major (推定)", 135, 268, "/mrs-green-apple-audio/cinderella.opus.b64", "/mrs-green-apple-audio/cinderella.jpg", 2),
];
