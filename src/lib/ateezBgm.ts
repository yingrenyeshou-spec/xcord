// ATEEZ の曲一覧 (原曲音源のみ。シンセデータは無い)。
// ユーザーの「She So Bad」は曲名としては実在しない — 2026-06-26 発の
// タイトル曲「BAD」(GOLDEN HOUR : Part.5) のサビのフック
// "She's so bad" のことと判断し、BAD を入れた (2026-11-20 調査)。
// BAD は 124 BPM・A minor (推定)。Web 情報 (PIU StepMania / mdworks) と
// 実音声の自己相関 (123.8)・グリッド集中度が一致。
// BOUNCY (K-HOT CHILLI PEPPERS) は THE WORLD EP.2 : OUTLAW (2023-06-16)
// のタイトル曲。BPM は 75 と 100 のバリアント試験で 100 を採用
// (NORMAL 76.2%→76.5%、HARD/EXPERT も 100 が良い)。
// キーはクロマ推定のため (推定) 付き。
// 曲 id は "ateez-<曲名>"。音源ファイルは public/ateez-audio/<曲名>.opus.b64。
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

export const ATEEZ_SONGS: IllitSong[] = [
  s("ateez-bad", "BAD", "GOLDEN HOUR : Part.5", 2026, "A minor (推定)", 124, 156, "/ateez-audio/bad.opus.b64", "/ateez-audio/bad.jpg"),
  s("ateez-bouncy", "BOUNCY (K-HOT CHILLI PEPPERS)", "THE WORLD EP.2 : OUTLAW", 2023, "G minor (推定)", 100, 187, "/ateez-audio/bouncy.opus.b64", "/ateez-audio/bouncy.jpg"),
  s("ateez-drip", "Drip", "GOLDEN HOUR : Part.6", 2026, "G minor (推定)", 158, 182, "/ateez-audio/drip.opus.b64", "/ateez-audio/drip.jpg"),
  s("ateez-lemon-drop", "Lemon Drop", "GOLDEN HOUR: Part.3", 2025, "A minor (推定)", 104, 179, "/ateez-audio/lemon-drop.opus.b64", "/ateez-audio/lemon-drop.jpg"),
  s("ateez-crazy-form", "Crazy Form", "THE WORLD EP.FIN : WILL", 2023, "F major (推定)", 79, 209, "/ateez-audio/crazy-form.opus.b64", "/ateez-audio/crazy-form.jpg", 1),
  s("ateez-work", "WORK", "GOLDEN HOUR : Part.1", 2024, "F major (推定)", 100, 181, "/ateez-audio/work.opus.b64", "/ateez-audio/work.jpg", 1),
];

// 推定メモ (クロマ推定で、出典が見つからず表示用の推定値を使っている曲):
// BAD の BPM 124 は Web (PIU StepMania / mdworks) と実測の両方で確認済み。
// キー BAD (A minor)・BOUNCY (G minor) はクロマ推定。
// 期待する音源ファイル名 (public/ateez-audio/):
// bad.opus.b64, bouncy.opus.b64
