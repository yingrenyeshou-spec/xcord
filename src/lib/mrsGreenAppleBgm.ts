// Mrs. GREEN APPLE の曲一覧 (原曲音源のみ。シンセデータは無い)。
// アルバム『POPS』(2026-09-30) 収録「シンデレラ」。BPM 135 は公開の分析で確認。
// 「WanteD! WanteD!」は 3rd アルバム『ENSEMBLE』(2018) 収録曲。
// 音源は公式の Remastered 2020 (ベストアルバム『5』収録、Universal 提供の公式オーディオ、
// itag 251 Opus 48kHz、219.3秒)。MV (245秒) ではなくアルバム音源側。
// BPM 160 は実音声のグリッド集中度で確定 (160: 1.881 / 80: 1.336 / 150: 1.013)。
// キーは実音声からの推定。曲 id は "mrs-green-apple-<曲名>"。
// 音源ファイルは public/mrs-green-apple-audio/<曲名>.opus.b64。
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

export const MRS_GREEN_APPLE_SONGS: IllitSong[] = [
  s("mrs-green-apple-cinderella", "シンデレラ", "POPS", 2026, "E major (推定)", 135, 275, "/mrs-green-apple-audio/cinderella.opus.b64", "/mrs-green-apple-audio/cinderella.jpg", 2),
  s("mrs-green-apple-wanted-wanted", "WanteD! WanteD!", "ENSEMBLE", 2018, "A minor (推定)", 160, 217, "/mrs-green-apple-audio/wanted-wanted.opus.b64", "/mrs-green-apple-audio/wanted-wanted.jpg"),
  s("mrs-green-apple-dance-hall", "ダンスホール", "Unity", 2022, "D major (推定)", 110, 203, "/mrs-green-apple-audio/dance-hall.opus.b64", "/mrs-green-apple-audio/dance-hall.jpg"),
  s("mrs-green-apple-ao-to-natsu", "青と夏", "青と夏", 2018, "E major (推定)", 185, 273, "/mrs-green-apple-audio/ao-to-natsu.opus.b64", "/mrs-green-apple-audio/ao-to-natsu.jpg", 2),
  s("mrs-green-apple-inferno", "インフェルノ", "インフェルノ", 2019, "E major (推定)", 185, 221, "/mrs-green-apple-audio/inferno.opus.b64", "/mrs-green-apple-audio/inferno.jpg", 1),
  s("mrs-green-apple-lilac", "ライラック", "ライラック", 2024, "Bb major (推定)", 150, 288, "/mrs-green-apple-audio/lilac.opus.b64", "/mrs-green-apple-audio/lilac.jpg", 2),
];
