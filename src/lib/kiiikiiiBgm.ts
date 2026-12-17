// KiiiKiii の曲一覧 (原曲音源のみ)。2026-12-17追加12曲。
// BPM・曲長は音源実測、キーは公開データ (推定は明記)。
// 音源ファイルは public/kiiikiii-audio/<曲名>.opus.b64。
import type { IllitSong } from "./illitBgm";

function s(id: string, title: string, album: string, year: number, key: string, bpm: number, durationSec: number, stem: string): IllitSong {
  return { id, title, album, year, key, bpm, durationSec, melody: [], harmony: [], bass: [], drums: [], loopsPerSong: 1,
    audioFile: `/kiiikiii-audio/${stem}.opus.b64`, audioParts: 2, cover: `/kiiikiii-audio/${stem}.jpg` };
}

export const KIIIKIII_SONGS: IllitSong[] = [
  s("kiiikiii-404-new-era", "404 (New Era)", "Delulu Pack", 2026, "E♭ minor (推定)", 127, 180, "404-new-era"),
  s("kiiikiii-i-do-me", "I DO ME", "UNCUT GEM", 2025, "C# major", 97, 191, "i-do-me"),
  s("kiiikiii-pop-off-pop-off", "Pop Off Pop Off", "WhyKiiiKiii", 2026, "A minor", 131, 141, "pop-off-pop-off"),
  s("kiiikiii-dancing-alone", "DANCING ALONE", "DANCING ALONE", 2025, "F# minor", 169, 199, "dancing-alone"),
  s("kiiikiii-debut-song", "DEBUT SONG", "UNCUT GEM", 2025, "C major (推定)", 158, 122, "debut-song"),
  s("kiiikiii-btg", "BTG", "UNCUT GEM", 2025, "E minor (推定)", 110, 190, "btg"),
  s("kiiikiii-groundwork", "GROUNDWORK", "UNCUT GEM", 2025, "C major (推定)", 96, 153, "groundwork"),
  s("kiiikiii-delulu", "Delulu", "Delulu Pack", 2026, "B minor", 122, 144, "delulu"),
  s("kiiikiii-underdogs", "UNDERDOGS", "Delulu Pack", 2026, "F minor", 162, 183, "underdogs"),
  s("kiiikiii-ever2late", "Ever2Late!", "WhyKiiiKiii", 2026, "F# major", 150, 153, "ever2late"),
  s("kiiikiii-candy-pink-magic-hole-flip-phone", "Candy Pink Magic Hole Flip Phone", "WhyKiiiKiii", 2026, "A# minor (=B♭ minor)", 148, 166, "candy-pink-magic-hole-flip-phone"),
  s("kiiikiii-to-me-from-me", "To Me From Me", "Delulu Pack", 2026, "A♭ major", 100, 198, "to-me-from-me"),
];
