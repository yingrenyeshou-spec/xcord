// RIIZE の曲一覧 (原曲音源のみ。シンセデータは無い)。
// 「Love 119」(2024、アルバム『RIIZING』収録、韓国語版)。
// BPM 99・キー A♭ major は Wikipedia の公開データで確認済み。
// 曲 id は "riize-<曲名>"。音源ファイルは public/riize-audio/<曲名>.opus.b64。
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

export const RIIZE_SONGS: IllitSong[] = [
  s("riize-love-119", "Love 119", "RIIZING", 2024, "Ab major", 99, 174, "/riize-audio/love-119.opus.b64", "/riize-audio/love-119.jpg"),
];
