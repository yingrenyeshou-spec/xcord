// IS:SUE の曲一覧 (原曲音源のみ。シンセデータは無い)。
// 「New Look」(Billboard Japan Hot 100 上位)。キー・BPM は実音声からの推定。
// 曲 id は "issue-<曲名>"。音源ファイルは public/issue-audio/<曲名>.opus.b64。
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

export const ISSUE_SONGS: IllitSong[] = [
  s("issue-new-look", "New Look", "New Look", 2026, "F major (推定)", 130, 186, "/issue-audio/new-look.opus.b64", "/issue-audio/new-look.jpg"),
];
