// INMU KING / YAJU-MC の曲 (原曲音源のみ。シンセデータは無い)。
// やじゅまん (YAJU-MC) による AI 生成のミーム曲。2026-08-10 公開
// (野獣の日)。野獣先輩 (Yaju Senpai) のネットミームが元。
// YouTube 1900万回以上、オリコン週間 YouTube チャート 2位。
// 音源は INMU KING REBORN (2026-11-08 公開の修正版、性的表現を除去)
// を使用 (学校の PC で使うサイトのため。オリジナルは 2026-10-22 に
// 性的コンテンツのポリシー違反で YouTube から削除)。
// 歌詞は LRCLIB (id 38026295) を REBORN 音源に合わせて +12.2s シフトし、
// 性的な語 (レイプ / 喘ぎ声 / ホモビ) を ♪ に伏せたもの。
// BPM 133.0 / offset 300ms は音声から実測 (方法D・残差法)。
// キーはクロマ推定のため (推定) 付き。
// 曲 id は "inmu-king"。音源ファイルは public/inmuking-audio/inmu-king.opus.b64。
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

export const INMUKING_SONGS: IllitSong[] = [
  s("inmu-king", "INMU KING", "INMU KING", 2026, "Bb minor (推定)", 133, 243, "/inmuking-audio/inmu-king.opus.b64", "/inmuking-audio/inmu-king.jpg", 2),
];

// 推定メモ (クロマ推定で、出典が見つからず表示用の推定値を使っている曲):
// INMU KING (Bb minor = A# minor、クロマ相関 0.519)。
// 期待する音源ファイル名 (public/inmuking-audio/):
// inmu-king.opus.b64 (5MB 超のため .part1/.part2 に分割)
