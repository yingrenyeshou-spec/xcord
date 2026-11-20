// M!LK の曲一覧 (原曲音源のみ。シンセデータは無い)。
// 「ザッツ!超常」(Billboard Japan Hot 100 上位)。キー・BPM は実音声からの推定。
// 曲 id は "milk-<曲名>"。音源ファイルは public/milk-audio/<曲名>.opus.b64。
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

export const MILK_SONGS: IllitSong[] = [
  s("milk-zattsu-choujou", "ザッツ!超常", "ザッツ!超常", 2026, "A minor (推定)", 152, 203, "/milk-audio/zattsu-choujou.opus.b64", "/milk-audio/zattsu-choujou.jpg"),
  s("milk-iijan", "イイじゃん", "M!X", 2025, "A minor (推定)", 135, 198, "/milk-audio/iijan.opus.b64", "/milk-audio/iijan.jpg"),
];
