// Ayumu Imazu の曲一覧 (原曲音源のみ。シンセデータは無い)。
// 「結び」(2026-10-02)。キー D major・BPM 106 は公開データで確認済み。
// 曲 id は "ayumu-imazu-<曲名>"。音源ファイルは public/ayumu-imazu-audio/<曲名>.opus.b64。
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

export const AYUMU_IMAZU_SONGS: IllitSong[] = [
  s("ayumu-imazu-musubi", "結び", "結び", 2026, "D major", 106, 205, "/ayumu-imazu-audio/musubi.opus.b64", "/ayumu-imazu-audio/musubi.jpg"),
];
