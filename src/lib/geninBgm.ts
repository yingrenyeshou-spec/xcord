// 原因は自分にある。の曲一覧 (原曲音源のみ。シンセデータは無い)。
// 5th シングル表題曲「ラブリーズン」(先行配信 2026-10-19、CD 2026-11-11)。
// Billboard Japan Hot 100 1 位。作詞・作曲 syudou。BPM 83 は実音声の
// 自己相関・オンセット一致で確認 (166 でも試験したが 83 が良い)。
// キーは実音声からの推定。曲 id は "genin-<曲名>"。
// 音源ファイルは public/genin-audio/<曲名>.opus.b64。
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

export const GENIN_SONGS: IllitSong[] = [
  s("genin-lovelyson", "ラブリーズン", "ラブリーズン", 2026, "F major (推定)", 83, 220, "/genin-audio/lovelyson.opus.b64", "/genin-audio/lovelyson.jpg"),
];
