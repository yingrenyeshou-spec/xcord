// Vaundy の曲一覧 (原曲音源のみ。シンセデータは無い)。
// 「しわあわせ」(2021)。キー F major・BPM 80 は公開データで確認済み。
// 曲 id は "vaundy-<曲名>"。音源ファイルは public/vaundy-audio/<曲名>.opus.b64。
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

export const VAUNDY_SONGS: IllitSong[] = [
  s("vaundy-shiawase", "しわあわせ", "しわあわせ", 2021, "F major", 80, 255, "/vaundy-audio/shiawase.opus.b64", "/vaundy-audio/shiawase.jpg", 2),
  s("vaundy-kaiju-no-hanauta", "怪獣の花唄", "strobo", 2020, "D major (推定)", 150, 225, "/vaundy-audio/kaiju-no-hanauta.opus.b64", "/vaundy-audio/kaiju-no-hanauta.jpg"),
];
