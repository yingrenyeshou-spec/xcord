// LE SSERAFIM の曲一覧 (原曲音源のみ。シンセデータは無い)。
// FEARLESS / ANTIFRAGILE / Perfect Night / EASY / CRAZY / HOT (2022–2025)。
// BPM・キーは tunebat の公開データで確認済み。
// 音源は公式アルバム版 (MV音源はイントロ／アウトロ付きで数秒〜数十秒長いため使わない)。
// 曲 id は "lessera-<曲名>"。音源ファイルは public/lessera-audio/<曲名>.opus.b64。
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

export const LESSERA_SONGS: IllitSong[] = [
  s("lessera-fearless", "FEARLESS", "FEARLESS", 2022, "G major", 104, 169, "/lessera-audio/fearless.opus.b64", "/lessera-audio/fearless.jpg"),
  s("lessera-antifragile", "ANTIFRAGILE", "ANTIFRAGILE", 2022, "B♭ minor", 105, 185, "/lessera-audio/antifragile.opus.b64", "/lessera-audio/antifragile.jpg"),
  s("lessera-perfect-night", "Perfect Night", "Perfect Night", 2023, "F major", 136, 159, "/lessera-audio/perfect-night.opus.b64", "/lessera-audio/perfect-night.jpg"),
  s("lessera-easy", "EASY", "EASY", 2024, "C major", 165, 165, "/lessera-audio/easy.opus.b64", "/lessera-audio/easy.jpg"),
  s("lessera-crazy", "CRAZY", "CRAZY", 2024, "B minor", 130, 165, "/lessera-audio/crazy.opus.b64", "/lessera-audio/crazy.jpg"),
  s("lessera-hot", "HOT", "HOT", 2025, "C major", 128, 144, "/lessera-audio/hot.opus.b64", "/lessera-audio/hot.jpg"),
];
