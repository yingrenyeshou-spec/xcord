// HANA の曲一覧 (原曲音源のみ。シンセデータは無い)。
// 「Slidin」(2026-10-29)。キー F♯ major・BPM 150 は公開データで確認済み。
// 曲 id は "hana-<曲名>"。音源ファイルは public/hana-audio/<曲名>.opus.b64。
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

export const HANA_SONGS: IllitSong[] = [
  s("hana-slidin", "Slidin", "Slidin", 2026, "F♯ major", 150, 159, "/hana-audio/slidin.opus.b64", "/hana-audio/slidin.jpg"),
  s("hana-rose", "ROSE", "ROSE", 2025, "A minor (推定)", 83, 166, "/hana-audio/rose.opus.b64", "/hana-audio/rose.jpg"),
  s("hana-blue-jeans", "Blue Jeans", "Blue Jeans", 2025, "D major (推定)", 74, 206, "/hana-audio/blue-jeans.opus.b64", "/hana-audio/blue-jeans.jpg", 1),
];
