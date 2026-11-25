// aespa の曲一覧 (原曲音源のみ。シンセデータは無い)。
// audioFile がある曲だけ原曲で再生できる。無い曲は「ダウンロード待ち」。
// キー・テンポは tunebat / Hooktheory / Wikipedia の公開データで検証済みの
// 曲と、未確認 (推定) の曲がある。BPM が推定の曲はファイル末尾の
// 「推定メモ」に列挙してある。
// 曲 id は "aespa-<曲名>"。音源ファイルは public/aespa-audio/<曲名>.opus.b64
// (ダウンロード担当がその命名で配置する。ファイルが着いたらこのファイルに
// audioFile を付けるだけでミュージック・設定 BGM・リズムゲームから使える)。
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

export const AESPA_SONGS: IllitSong[] = [
  s("aespa-supernova", "Supernova", "Armageddon", 2024, "B minor", 120, 179, "/aespa-audio/supernova.opus.b64", "/aespa-audio/supernova.jpg"),
  s("aespa-armageddon", "Armageddon", "Armageddon", 2024, "A major", 92, 196, "/aespa-audio/armageddon.opus.b64", "/aespa-audio/armageddon.jpg"),
  s("aespa-whiplash", "Whiplash", "Whiplash", 2024, "B♭ minor", 126, 183, "/aespa-audio/whiplash.opus.b64", "/aespa-audio/whiplash.jpg"),
  s("aespa-next-level", "Next Level", "Next Level", 2021, "B minor", 109, 222, "/aespa-audio/next-level.opus.b64", "/aespa-audio/next-level.jpg", 2),
  s("aespa-savage", "Savage", "Savage", 2021, "A major", 147, 238, "/aespa-audio/savage.opus.b64", "/aespa-audio/savage.jpg", 2),
  s("aespa-black-mamba", "Black Mamba", "Black Mamba", 2020, "D major", 90, 175, "/aespa-audio/black-mamba.opus.b64", "/aespa-audio/black-mamba.jpg"),
  s("aespa-spicy", "Spicy", "MY WORLD", 2023, "B minor", 115, 197, "/aespa-audio/spicy.opus.b64", "/aespa-audio/spicy.jpg"),
  s("aespa-drama", "Drama", "Drama", 2023, "F♯ minor", 131, 215, "/aespa-audio/drama.opus.b64", "/aespa-audio/drama.jpg", 2),
  s("aespa-girls", "Girls", "Girls", 2022, "G minor (推定)", 140, 240, "/aespa-audio/girls.opus.b64", "/aespa-audio/girls.jpg", 2),
  s("aespa-illusion", "Illusion", "Girls", 2022, "C minor (推定)", 102, 194, "/aespa-audio/illusion.opus.b64", "/aespa-audio/illusion.jpg"),
  s("aespa-hold-on-tight", "Hold On Tight", "MY WORLD", 2023, "A minor (推定)", 100, 150, "/aespa-audio/hold-on-tight.opus.b64", "/aespa-audio/hold-on-tight.jpg"),
  s("aespa-better-things", "Better Things", "Better Things", 2023, "C major (推定)", 104, 203, "/aespa-audio/better-things.opus.b64", "/aespa-audio/better-things.jpg", 2),
  s("aespa-hot-mess", "Hot Mess", "Hot Mess", 2024, "D minor (推定)", 128, 192, "/aespa-audio/hot-mess.opus.b64", "/aespa-audio/hot-mess.jpg"),
  s("aespa-dirty-work", "Dirty Work", "Dirty Work", 2025, "G minor (推定)", 124, 180, "/aespa-audio/dirty-work.opus.b64", "/aespa-audio/dirty-work.jpg"),
  s("aespa-rich-man", "Rich Man", "Rich Man", 2025, "A minor (推定)", 122, 198, "/aespa-audio/rich-man.opus.b64", "/aespa-audio/rich-man.jpg"),
  s("aespa-lemonade", "LEMONADE", "LEMONADE", 2026, "E major (推定)", 128, 187, "/aespa-audio/lemonade.opus.b64", "/aespa-audio/lemonade.jpg"),
  s("aespa-drift", "Drift", "Rich Man", 2025, "A minor (推定)", 200, 177, "/aespa-audio/drift.opus.b64", "/aespa-audio/drift.jpg"),
  // 2026-11-25 追加 (support-ticket cmwvjrdik B班): Welcome To My World は
  // BPM 152 (jog.fm; 実測は半分の 76 を拾うため 2 倍を採用)、キー C major は
  // クロマ推定。Live My Life は BPM 137 を実測 (jog.fm も 137)、キー B♭ major
  // はクロマ推定。Thirsty は BPM 78 (jog.fm; 実測 77.4)、キー A♭ major は
  // クロマ推定。長さはすべて実音声の ffprobe で確認。
  s("aespa-welcome-to-my-world", "Welcome To My World", "MY WORLD", 2023, "C major (推定)", 152, 207, "/aespa-audio/welcome-to-my-world.opus.b64", "/aespa-audio/welcome-to-my-world.jpg"),
  s("aespa-live-my-life", "Live My Life", "Armageddon", 2024, "B♭ major (推定)", 137, 159, "/aespa-audio/live-my-life.opus.b64", "/aespa-audio/live-my-life.jpg"),
  s("aespa-thirsty", "Thirsty", "MY WORLD", 2023, "A♭ major (推定)", 78, 194, "/aespa-audio/thirsty.opus.b64", "/aespa-audio/thirsty.jpg"),
];

// 推定メモ (出典が見つからず、表示用の推定値を使っている曲):
// Girls: キー G minor・BPM 140 ともに推定。Illusion: キー C minor・BPM 102
// ともに推定。Hold On Tight: キー A minor・BPM 100 ともに推定、長さ未記入。
// Better Things: キー C major・BPM 104 ともに推定、長さ未記入。
// Hot Mess: キー D minor・BPM 128 ともに推定、長さ未記入。
// Dirty Work: キー G minor・BPM 124 ともに推定、長さ未記入。
// Rich Man: キー A minor・BPM 122 ともに推定、長さ未記入。
// 期待する音源ファイル名 (public/aespa-audio/):
// supernova.opus.b64, armageddon.opus.b64, whiplash.opus.b64,
// next-level.opus.b64, savage.opus.b64, black-mamba.opus.b64,
// spicy.opus.b64, drama.opus.b64, girls.opus.b64, illusion.opus.b64,
// hold-on-tight.opus.b64, better-things.opus.b64, hot-mess.opus.b64,
// dirty-work.opus.b64, rich-man.opus.b64
