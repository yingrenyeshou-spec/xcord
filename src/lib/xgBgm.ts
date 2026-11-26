// XG の曲一覧 (原曲音源のみ。シンセデータは無い)。
// 「DEPENDS」(Billboard Japan Hot 100 上位)。キー・BPM は実音声からの推定。
// 曲 id は "xg-<曲名>"。音源ファイルは public/xg-audio/<曲名>.opus.b64。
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

export const XG_SONGS: IllitSong[] = [
  s("xg-depends", "DEPENDS", "DEPENDS", 2026, "D major (推定)", 111, 185, "/xg-audio/depends.opus.b64", "/xg-audio/depends.jpg"),
  s("xg-shooting-star", "SHOOTING STAR", "SHOOTING STAR", 2023, "A major (推定)", 163, 204, "/xg-audio/shooting-star.opus.b64", "/xg-audio/shooting-star.jpg"),
  s("xg-woke-up", "WOKE UP", "WOKE UP", 2024, "Bb minor (推定)", 147, 192, "/xg-audio/woke-up.opus.b64", "/xg-audio/woke-up.jpg", 1),
  s("xg-left-right", "LEFT RIGHT", "LEFT RIGHT", 2023, "Bb minor (推定)", 100, 208, "/xg-audio/left-right.opus.b64", "/xg-audio/left-right.jpg", 1),
];
