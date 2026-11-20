// YENA (チェ・イェナ) の曲一覧 (原曲音源のみ。シンセデータは無い)。
// 元 IZ*ONE のソロ歌手。SMILEY (feat. BIBI) / SMARTPHONE /
// Hate Rodrigo (feat. YUQI) / NEMONEMO / Love War (feat. BE'O) /
// Good Morning / DNA / Catch Catch (2022–2026) のタイトル曲 8 曲を収録。
// NEMONEMO の BPM 138 は Tunebat・Pump It Up・osu! の公開データと
// 実音声のグリッド集中度 (138: 2.182 vs 69: 1.477) が一致。
// キーは Tunebat の公開データ (NEMONEMO: C# major、Catch Catch: F minor) とクロマ推定。
// Catch Catch の BPM 138 は Tunebat・Hooktheory・SongBPM の公開データと
// 実音声のグリッド集中度 (138: 2.432 vs 69: 1.503、276: 1.969) が一致。
// 曲 id は "yena-<曲名>"。音源ファイルは public/yena-audio/<曲名>.opus.b64。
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

export const YENA_SONGS: IllitSong[] = [
  s("yena-smiley", "SMILEY (feat. BIBI)", "ˣ‿ˣ (SMiLEY)", 2022, "A major (推定)", 104, 173, "/yena-audio/smiley.opus.b64", "/yena-audio/smiley.jpg"),
  s("yena-smartphone", "SMARTPHONE", "SMARTPHONE", 2022, "A major (推定)", 88, 199, "/yena-audio/smartphone.opus.b64", "/yena-audio/smartphone.jpg"),
  s("yena-hate-rodrigo", "Hate Rodrigo (feat. YUQI)", "HATE XX", 2023, "E major (推定)", 113.3, 181, "/yena-audio/hate-rodrigo.opus.b64", "/yena-audio/hate-rodrigo.jpg"),
  s("yena-nemonemo", "NEMONEMO", "NEMONEMO", 2024, "C# major", 138, 178, "/yena-audio/nemonemo.opus.b64", "/yena-audio/nemonemo.jpg"),
  s("yena-love-war", "Love War (feat. BE'O)", "Love War", 2023, "C minor (推定)", 150, 188, "/yena-audio/love-war.opus.b64", "/yena-audio/love-war.jpg"),
  s("yena-good-morning", "Good Morning", "GOOD MORNING", 2024, "G minor (推定)", 182, 185, "/yena-audio/good-morning.opus.b64", "/yena-audio/good-morning.jpg"),
  s("yena-dna", "DNA", "DNA", 2024, "D major (推定)", 175, 197, "/yena-audio/dna.opus.b64", "/yena-audio/dna.jpg"),
  s("yena-catch-catch", "Catch Catch", "Love Catcher", 2026, "F minor", 138, 180, "/yena-audio/catch-catch.opus.b64", "/yena-audio/catch-catch.jpg"),
];
