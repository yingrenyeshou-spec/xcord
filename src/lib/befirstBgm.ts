// BE:FIRST の曲一覧 (原曲音源のみ。シンセデータは無い)。
// 「NOW U KNOW」(Billboard Japan Hot 100 上位)。キー・BPM は実音声からの推定。
// 曲 id は "befirst-<曲名>"。音源ファイルは public/befirst-audio/<曲名>.opus.b64。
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

export const BEFIRST_SONGS: IllitSong[] = [
  s("befirst-now-u-know", "NOW U KNOW", "NOW U KNOW", 2026, "D major (推定)", 100, 179, "/befirst-audio/now-u-know.opus.b64", "/befirst-audio/now-u-know.jpg"),
  s("befirst-boom-boom-back", "Boom Boom Back", "2:BE", 2023, "G minor (推定)", 100, 188, "/befirst-audio/boom-boom-back.opus.b64", "/befirst-audio/boom-boom-back.jpg"),
  s("befirst-mainstream", "Mainstream", "Mainstream", 2023, "F major (推定)", 100, 207, "/befirst-audio/mainstream.opus.b64", "/befirst-audio/mainstream.jpg", 1),
  s("befirst-smile-again", "Smile Again", "Smile Again", 2023, "D major (推定)", 108, 222, "/befirst-audio/smile-again.opus.b64", "/befirst-audio/smile-again.jpg", 1),
];
