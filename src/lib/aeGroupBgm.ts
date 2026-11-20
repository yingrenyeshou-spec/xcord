// Aぇ! group の曲一覧 (原曲音源のみ。シンセデータは無い)。
// 「Emotion」(2026-11-04)。キー A major・BPM 190 は公開のコード分析で確認。
// 曲 id は "ae-group-<曲名>"。音源ファイルは public/ae-group-audio/<曲名>.opus.b64。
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

export const AE_GROUP_SONGS: IllitSong[] = [
  s("ae-group-emotion", "Emotion", "Emotion", 2026, "A major", 190, 187, "/ae-group-audio/emotion.opus.b64", "/ae-group-audio/emotion.jpg"),
  s("ae-group-beginning", "《A》BEGINNING", "《A》BEGINNING", 2024, "F# minor (推定)", 125, 234, "/ae-group-audio/beginning.opus.b64", "/ae-group-audio/beginning.jpg"),
];
