// TWICE の曲一覧 (原曲音源のみ。シンセデータは無い)。
// 人気順 (Spotify 累計ストリーム、2026-11-19 時点: What is Love? 719M、
// FANCY 652M、The Feels 600M、I CAN'T STOP ME 527M、Feel Special 485M、
// Strategy 381M、Talk that Talk 340M、YES or YES 338M、
// Dance The Night Away 302M、TT 278M)。最新タイトル曲 THIS IS FOR
// (2025-07-11、4th フルアルバム) と ONE SPARK (2024)、SET ME FREE /
// MOONLIGHT SUNRISE (2023) も収録。Strategy は公式タイトル曲の
// Megan Thee Stallion フィーチャー版。
// 2026-11-20 に人気曲 10 曲を追加 (KNOCK KNOCK / Heart Shaker /
// SIGNAL / Alcohol-Free / More & More / SCIENTIST / Like OOH-AHH /
// CRY FOR ME / One More Time / BDZ)。Heart Shaker の BPM 164 と
// Alcohol-Free の BPM 97・BDZ の BPM 138 は Tunebat 公表値と
// 実音声のグリッド集中度が一致 (方法D の罠で 109 / 109 / 69 と
// 誤測定されていたのを修正)。
// キー・BPM は実音声からの測定 (BPM はオンセット一致で確認)。
// tunebat で検証済みの曲: The Feels (A major, 120)、Strategy (D major, 110)、
// TT (D major)、CHEER UP (F♯ major)、THIS IS FOR (C♯ minor)。
// 曲 id は "twice-<曲名>"。音源ファイルは public/twice-audio/<曲名>.opus.b64。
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

export const TWICE_SONGS: IllitSong[] = [
  s("twice-what-is-love", "What is Love?", "What is Love?", 2018, "A♭ minor (推定)", 105, 209, "/twice-audio/what-is-love.opus.b64", "/twice-audio/what-is-love.jpg"),
  s("twice-fancy", "FANCY", "FANCY YOU", 2019, "G minor (推定)", 100, 214, "/twice-audio/fancy.opus.b64", "/twice-audio/fancy.jpg"),
  s("twice-the-feels", "The Feels", "The Feels", 2021, "A major", 120, 198, "/twice-audio/the-feels.opus.b64", "/twice-audio/the-feels.jpg"),
  s("twice-i-cant-stop-me", "I CAN'T STOP ME", "Eyes wide open", 2020, "B♭ minor (推定)", 118, 206, "/twice-audio/i-cant-stop-me.opus.b64", "/twice-audio/i-cant-stop-me.jpg"),
  s("twice-feel-special", "Feel Special", "Feel Special", 2019, "A♭ major (推定)", 110, 206, "/twice-audio/feel-special.opus.b64", "/twice-audio/feel-special.jpg"),
  s("twice-strategy", "Strategy (feat. Megan Thee Stallion)", "STRATEGY", 2024, "D major", 110, 202, "/twice-audio/strategy.opus.b64", "/twice-audio/strategy.jpg"),
  s("twice-talk-that-talk", "Talk that Talk", "BETWEEN 1&2", 2022, "A♭ minor (推定)", 200, 178, "/twice-audio/talk-that-talk.opus.b64", "/twice-audio/talk-that-talk.jpg"),
  s("twice-yes-or-yes", "YES or YES", "YES or YES", 2018, "F♯ major (推定)", 110, 238, "/twice-audio/yes-or-yes.opus.b64", "/twice-audio/yes-or-yes.jpg", 2),
  s("twice-dance-the-night-away", "Dance The Night Away", "Summer Nights", 2018, "F major (推定)", 120, 180, "/twice-audio/dance-the-night-away.opus.b64", "/twice-audio/dance-the-night-away.jpg"),
  s("twice-tt", "TT", "TWICEcoaster : LANE 1", 2016, "D major", 123, 213, "/twice-audio/tt.opus.b64", "/twice-audio/tt.jpg", 2),
  s("twice-cheer-up", "CHEER UP", "PAGE TWO", 2016, "F♯ major", 115, 208, "/twice-audio/cheer-up.opus.b64", "/twice-audio/cheer-up.jpg"),
  s("twice-one-spark", "ONE SPARK", "With YOU-th", 2024, "D major (推定)", 104, 184, "/twice-audio/one-spark.opus.b64", "/twice-audio/one-spark.jpg"),
  s("twice-this-is-for", "THIS IS FOR", "THIS IS FOR", 2025, "C♯ minor", 224, 131, "/twice-audio/this-is-for.opus.b64", "/twice-audio/this-is-for.jpg"),
  s("twice-set-me-free", "SET ME FREE", "READY TO BE", 2023, "G minor (推定)", 132, 182, "/twice-audio/set-me-free.opus.b64", "/twice-audio/set-me-free.jpg"),
  s("twice-moonlight-sunrise", "MOONLIGHT SUNRISE", "READY TO BE", 2023, "A♭ major (推定)", 100, 180, "/twice-audio/moonlight-sunrise.opus.b64", "/twice-audio/moonlight-sunrise.jpg"),
  s("twice-takedown", "TAKEDOWN", "THIS IS FOR (DELUXE)", 2025, "E major (推定)", 140, 181, "/twice-audio/takedown.opus.b64", "/twice-audio/takedown.jpg"),
  s("twice-likey", "LIKEY", "twicetagram", 2017, "A minor (推定)", 132, 208, "/twice-audio/likey.opus.b64", "/twice-audio/likey.jpg"),
  s("twice-knock-knock", "KNOCK KNOCK", "TWICEcoaster : LANE 2", 2017, "A♭ minor (推定)", 130, 196, "/twice-audio/knock-knock.opus.b64", "/twice-audio/knock-knock.jpg"),
  s("twice-heart-shaker", "Heart Shaker", "Merry & Happy", 2017, "A♭ major", 164, 188, "/twice-audio/heart-shaker.opus.b64", "/twice-audio/heart-shaker.jpg"),
  s("twice-signal", "SIGNAL", "SIGNAL", 2017, "A minor (推定)", 104, 197, "/twice-audio/signal.opus.b64", "/twice-audio/signal.jpg"),
  s("twice-alcohol-free", "Alcohol-Free", "Taste of Love", 2021, "A♭ major", 97, 210, "/twice-audio/alcohol-free.opus.b64", "/twice-audio/alcohol-free.jpg"),
  s("twice-more-and-more", "More & More", "MORE & MORE", 2020, "F major (推定)", 107, 200, "/twice-audio/more-and-more.opus.b64", "/twice-audio/more-and-more.jpg"),
  s("twice-scientist", "SCIENTIST", "Formula of Love: O+T=<3", 2021, "F♯ major (推定)", 113, 196, "/twice-audio/scientist.opus.b64", "/twice-audio/scientist.jpg"),
  s("twice-like-ooh-ahh", "Like OOH-AHH", "The Story Begins", 2015, "B♭ minor (推定)", 94.7, 214, "/twice-audio/like-ooh-ahh.opus.b64", "/twice-audio/like-ooh-ahh.jpg"),
  s("twice-cry-for-me", "CRY FOR ME", "CRY FOR ME", 2020, "F major (推定)", 145, 204, "/twice-audio/cry-for-me.opus.b64", "/twice-audio/cry-for-me.jpg"),
  s("twice-one-more-time", "One More Time", "One More Time", 2017, "G major (推定)", 130, 183, "/twice-audio/one-more-time.opus.b64", "/twice-audio/one-more-time.jpg"),
  s("twice-bdz", "BDZ", "BDZ", 2018, "A♭ major (推定)", 138, 198, "/twice-audio/bdz.opus.b64", "/twice-audio/bdz.jpg"),
  // 2026-11-25 追加 (support-ticket cmwvjrdik B班): Celebrate は TWICE JAPAN
  // 4th ALBUM『Celebrate』(2022) の表題曲。BPM 112 は実音声のオンセット
  // 自己相関で実測 (conf 17.1)、キー D major はクロマ推定。
  s("twice-celebrate", "Celebrate", "Celebrate", 2022, "D major (推定)", 112, 188, "/twice-audio/celebrate.opus.b64", "/twice-audio/celebrate.jpg"),
];

// 推定メモ (クロマ推定で、出典が見つからず表示用の推定値を使っている曲):
// What is Love? (A♭ minor)、FANCY (G minor)、I CAN'T STOP ME (B♭ minor)、
// Feel Special (A♭ major)、Talk that Talk (A♭ minor)、YES or YES (F♯ major)、
// Dance The Night Away (F major)、ONE SPARK (D major)、SET ME FREE (G minor)、
// MOONLIGHT SUNRISE (A♭ major) のキーと、BPM (Talk that Talk 200、
// THIS IS FOR 224 はオンセット一致で確認した倍速グリッド値)。
// TT のキー D major は tunebat、CHEER UP のキー F♯ major・THIS IS FOR の
// キー C♯ minor・The Feels のキー A major・Strategy のキー D major も tunebat。
// 期待する音源ファイル名 (public/twice-audio/):
// what-is-love.opus.b64, fancy.opus.b64, the-feels.opus.b64,
// i-cant-stop-me.opus.b64, feel-special.opus.b64, strategy.opus.b64,
// talk-that-talk.opus.b64, yes-or-yes.opus.b64, dance-the-night-away.opus.b64,
// tt.opus.b64, cheer-up.opus.b64, one-spark.opus.b64, this-is-for.opus.b64,
// set-me-free.opus.b64, moonlight-sunrise.opus.b64,
// knock-knock.opus.b64, heart-shaker.opus.b64, signal.opus.b64,
// alcohol-free.opus.b64, more-and-more.opus.b64, scientist.opus.b64,
// like-ooh-ahh.opus.b64, cry-for-me.opus.b64, one-more-time.opus.b64,
// bdz.opus.b64
