// LE SSERAFIM の曲一覧 (原曲音源のみ。シンセデータは無い)。
// FEARLESS / ANTIFRAGILE / Perfect Night / EASY / CRAZY / HOT (2022–2025)。
// 2026-11-20 に人気曲 16 曲を追加 (Smart / UNFORGIVEN / SPAGHETTI /
// Eve, Psyche & The Bluebeard's wife / Sour Grapes / ICONIC BY MISTAKE /
// Impurities / 1-800-hot-n-fun / Blue Flame / Good Parts / BOOMPALA /
// CELEBRATION / Come Over / DIFFERENT / Made My Night / Ash)。
// 追加 16 曲の BPM・offset は実音声から実測 (flux 集中度 + downbeatOcc +
// LRC アンカーの総合判定。方法D だけだと逆位相を拾う曲が多く、ash は
// conc 0.55 の誤った位相から 160ms に修正。BPM・キーは測定値のため
// キーには (推定) を付けた)。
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
  s("lessera-smart", "Smart", "EASY", 2024, "B♭ major (推定)", 120, 166, "/lessera-audio/smart.opus.b64", "/lessera-audio/smart.jpg"),
  s("lessera-unforgiven", "UNFORGIVEN (feat. Nile Rodgers)", "UNFORGIVEN", 2023, "E major (推定)", 130, 182, "/lessera-audio/unforgiven.opus.b64", "/lessera-audio/unforgiven.jpg"),
  s("lessera-spaghetti", "SPAGHETTI (feat. j-hope of BTS)", "SPAGHETTI", 2026, "A minor (推定)", 111.5, 172, "/lessera-audio/spaghetti.opus.b64", "/lessera-audio/spaghetti.jpg"),
  s("lessera-eve-psyche", "Eve, Psyche & The Bluebeard's wife", "UNFORGIVEN", 2023, "B♭ major (推定)", 143, 186, "/lessera-audio/eve-psyche.opus.b64", "/lessera-audio/eve-psyche.jpg"),
  s("lessera-sour-grapes", "Sour Grapes", "FEARLESS", 2022, "E major (推定)", 140, 197, "/lessera-audio/sour-grapes.opus.b64", "/lessera-audio/sour-grapes.jpg"),
  s("lessera-iconic-by-mistake", "ICONIC BY MISTAKE", "ICONIC BY MISTAKE", 2026, "A major (推定)", 150, 178, "/lessera-audio/iconic-by-mistake.opus.b64", "/lessera-audio/iconic-by-mistake.jpg"),
  s("lessera-impurities", "Impurities", "ANTIFRAGILE", 2022, "A minor (推定)", 90, 196, "/lessera-audio/impurities.opus.b64", "/lessera-audio/impurities.jpg"),
  s("lessera-1-800-hot-n-fun", "1-800-hot-n-fun", "CRAZY", 2024, "A minor (推定)", 119, 173, "/lessera-audio/1-800-hot-n-fun.opus.b64", "/lessera-audio/1-800-hot-n-fun.jpg"),
  s("lessera-blue-flame", "Blue Flame", "FEARLESS", 2022, "A minor (推定)", 112, 202, "/lessera-audio/blue-flame.opus.b64", "/lessera-audio/blue-flame.jpg"),
  s("lessera-good-parts", "Good Parts (when the quality is bad but I am)", "UNFORGIVEN", 2023, "C major (推定)", 151, 156, "/lessera-audio/good-parts.opus.b64", "/lessera-audio/good-parts.jpg"),
  s("lessera-boompala", "BOOMPALA", "PUREFLOW pt.1", 2026, "G major (推定)", 106, 177, "/lessera-audio/boompala.opus.b64", "/lessera-audio/boompala.jpg"),
  s("lessera-celebration", "CELEBRATION", "PUREFLOW pt.1", 2026, "C♯ minor (推定)", 150, 153, "/lessera-audio/celebration.opus.b64", "/lessera-audio/celebration.jpg"),
  s("lessera-come-over", "Come Over", "Come Over", 2024, "D major (推定)", 104, 137, "/lessera-audio/come-over.opus.b64", "/lessera-audio/come-over.jpg"),
  s("lessera-different", "DIFFERENT", "DIFFERENT", 2025, "B♭ minor (推定)", 111, 142, "/lessera-audio/different.opus.b64", "/lessera-audio/different.jpg"),
  s("lessera-made-my-night", "Made My Night", "Made My Night", 2026, "A minor (推定)", 124, 126, "/lessera-audio/made-my-night.opus.b64", "/lessera-audio/made-my-night.jpg"),
  s("lessera-ash", "Ash", "SPAGHETTI", 2026, "G minor (推定)", 112, 198, "/lessera-audio/ash.opus.b64", "/lessera-audio/ash.jpg"),
  // 2026-11-25 追加 (support-ticket cmwvjrdik B班): Star Signs は JAPAN 3rd
  // SINGLE 'CRAZY' (2024) 収録。A major・117 BPM は tunebat の公開データ。
  s("lessera-star-signs", "Star Signs", "CRAZY", 2024, "A major", 117, 161, "/lessera-audio/star-signs.opus.b64", "/lessera-audio/star-signs.jpg"),
];
