// IVE の曲一覧 (原曲音源のみ。シンセデータは無い)。
// audioFile がある曲だけ原曲で再生できる。無い曲は「ダウンロード待ち」。
// キー・テンポは tunebat / Hooktheory の公開データで検証済みの曲と、
// 未確認 (推定) の曲がある。BPM が推定の曲はファイル末尾の推定メモに列挙。
// 曲 id は "ive-<曲名>"。音源ファイルは public/ive-audio/<曲名>.opus.b64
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
  };
}

export const IVE_SONGS: IllitSong[] = [
  // 新曲・タイトル曲で人気が高いため先頭に置く (2026-11-18 追加)。
  s("ive-looks-can-kill", "Looks Can Kill", "Looks Can Kill", 2026, "F♯ minor", 130, 196, "/ive-audio/looks-can-kill.opus.b64", "/ive-audio/looks-can-kill.jpg"),
  s("ive-mirror-mirror", "Mirror Mirror", "Looks Can Kill", 2026, "E major (推定)", 97, 200, "/ive-audio/mirror-mirror.opus.b64", "/ive-audio/mirror-mirror.jpg"),
  s("ive-snakeskin", "SNAKESKIN", "Looks Can Kill", 2026, "B♭ major (推定)", 160, 201, "/ive-audio/snakeskin.opus.b64", "/ive-audio/snakeskin.jpg"),
  s("ive-crumbs", "CRUMBS", "Looks Can Kill", 2026, "A minor (推定)", 130, 188, "/ive-audio/crumbs.opus.b64", "/ive-audio/crumbs.jpg"),
  s("ive-girls-girls-girls", "Girls Girls Girls", "Looks Can Kill", 2026, "A minor (推定)", 100, 163, "/ive-audio/girls-girls-girls.opus.b64", "/ive-audio/girls-girls-girls.jpg"),
  s("ive-glow-motion", "Glow Motion", "Looks Can Kill", 2026, "E major (推定)", 140, 182, "/ive-audio/glow-motion.opus.b64", "/ive-audio/glow-motion.jpg"),
  s("ive-bang-bang", "BANG BANG", "BANG BANG", 2026, "E major (推定)", 152, 178, "/ive-audio/bang-bang.opus.b64", "/ive-audio/bang-bang.jpg"),
  s("ive-eleven", "ELEVEN", "ELEVEN", 2021, "A major", 120, 179, "/ive-audio/eleven.opus.b64", "/ive-audio/eleven.jpg"),
  s("ive-love-dive", "LOVE DIVE", "LOVE DIVE", 2022, "C♯ minor", 118, 177, "/ive-audio/love-dive.opus.b64", "/ive-audio/love-dive.jpg"),
  // Hooktheory は After LIKE を 250 BPM と記録しているが、2 倍速表記のため
  // 実感テンポの 125 BPM を採用する。
  s("ive-after-like", "After LIKE", "After LIKE", 2022, "D minor", 125, 177, "/ive-audio/after-like.opus.b64", "/ive-audio/after-like.jpg"),
  s("ive-kitsch", "Kitsch", "I've IVE", 2023, "C minor (推定)", 130, 194, "/ive-audio/kitsch.opus.b64", "/ive-audio/kitsch.jpg"),
  s("ive-i-am", "I AM", "I've IVE", 2023, "F minor (推定)", 120, 184, "/ive-audio/i-am.opus.b64", "/ive-audio/i-am.jpg"),
  s("ive-baddie", "Baddie", "I'VE MINE", 2023, "G minor (推定)", 132, 154, "/ive-audio/baddie.opus.b64", "/ive-audio/baddie.jpg"),
  s("ive-heya", "HEYA", "IVE SWITCH", 2024, "D minor (推定)", 128, 189, "/ive-audio/heya.opus.b64", "/ive-audio/heya.jpg"),
  s("ive-accendio", "Accendio", "IVE SWITCH", 2024, "A minor (推定)", 126, 192, "/ive-audio/accendio.opus.b64", "/ive-audio/accendio.jpg"),
  s("ive-either-way", "Either Way", "I'VE MINE", 2023, "C major (推定)", 96, 167, "/ive-audio/either-way.opus.b64", "/ive-audio/either-way.jpg"),
  s("ive-rebel-heart", "REBEL HEART", "IVE EMPATHY", 2025, "F minor (推定)", 132, 188, "/ive-audio/rebel-heart.opus.b64", "/ive-audio/rebel-heart.jpg"),
  s("ive-attitude", "ATTITUDE", "IVE EMPATHY", 2025, "C♯ major", 118, 195, "/ive-audio/attitude.opus.b64", "/ive-audio/attitude.jpg"),
  s("ive-tko", "TKO", "IVE EMPATHY", 2025, "B minor", 105, 186, "/ive-audio/tko.opus.b64", "/ive-audio/tko.jpg"),
  s("ive-xoxz", "XOXZ", "IVE SECRET", 2025, "A♭ major", 98, 154, "/ive-audio/xoxz.opus.b64", "/ive-audio/xoxz.jpg"),
  s("ive-blackhole", "BLACKHOLE", "REVIVE+", 2026, "A minor (推定)", 126, 194, "/ive-audio/blackhole.opus.b64", "/ive-audio/blackhole.jpg"),
  s("ive-fireworks", "Fireworks", "REVIVE+", 2026, "D major (推定)", 132, 180, "/ive-audio/fireworks.opus.b64", "/ive-audio/fireworks.jpg"),
  // 2026-11-25 追加 (support-ticket cmwvjrdik B班): Off The Record は
  // B♭ major・108 BPM (tunebat)。Mine は BPM 129 を実音声のオンセット
  // 自己相関で実測、キー E major はクロマ推定 (いずれも推定)。
  s("ive-off-the-record", "Off The Record", "I'VE MINE", 2023, "B♭ major", 108, 189, "/ive-audio/off-the-record.opus.b64", "/ive-audio/off-the-record.jpg"),
  s("ive-mine", "Mine", "I've IVE", 2023, "E major (推定)", 129, 190, "/ive-audio/mine.opus.b64", "/ive-audio/mine.jpg"),
];

// 推定メモ (出典が見つからず、表示用の推定値を使っている曲):
// Kitsch: キー C minor・BPM 130 ともに推定。I AM: キー F minor は推定
// (BPM 120 は公開の議論で確認)。Baddie: キー G minor・BPM 132 ともに推定。
// HEYA: キー D minor・BPM 128 ともに推定。Accendio: キー A minor・
// BPM 126 ともに推定。Either Way: キー C major・BPM 96 ともに推定。
// REBEL HEART: キー F minor・BPM 132 ともに推定。
// Mirror Mirror / SNAKESKIN / CRUMBS / Girls Girls Girls / Glow Motion /
// BANG BANG: キー・BPM ともに実音声からの推定 (BPM はオンセット一致で確認)。
// 期待する音源ファイル名 (public/ive-audio/):
// eleven.opus.b64, love-dive.opus.b64, after-like.opus.b64,
// kitsch.opus.b64, i-am.opus.b64, baddie.opus.b64, heya.opus.b64,
// accendio.opus.b64, either-way.opus.b64, rebel-heart.opus.b64,
// attitude.opus.b64, tko.opus.b64, xoxz.opus.b64,
// mirror-mirror.opus.b64, snakeskin.opus.b64, crumbs.opus.b64,
// girls-girls-girls.opus.b64, glow-motion.opus.b64, bang-bang.opus.b64
