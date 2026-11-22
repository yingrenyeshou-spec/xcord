// 一条ゆうの曲一覧 (原曲音源のみ。シンセデータは無い)。
// 12th シングル「多摩川で、恋…したい♡」(2026-09-30、RAMUNE TUNES)。
// TikTok でバズったヒット曲。キー・BPM は実音声からの推定。
// 曲 id は "ichijo-yuu-<曲名>"。音源ファイルは public/ichijo-yuu-audio/<曲名>.opus.b64。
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

export const ICHIJO_YUU_SONGS: IllitSong[] = [
  s("ichijo-yuu-tamagawa", "多摩川で、恋…したい♡", "多摩川で、恋…したい♡", 2026, "G major (推定)", 122, 274, "/ichijo-yuu-audio/tamagawa.opus.b64", "/ichijo-yuu-audio/tamagawa.jpg", 2),
];
