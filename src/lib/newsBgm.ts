// NEWS の曲一覧 (原曲音源のみ。シンセデータは無い)。
// ユーザー指定の「チャンカパーナ」(17th シングル、2012-07-18) と、
// 人気曲「weeeek」(7th シングル、2007-11-07) の 2 曲を収録。
// キーはクロマ推定のため (推定) 付き。
// 曲 id は "news-<曲名>"。音源ファイルは public/news-audio/<曲名>.opus.b64。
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

export const NEWS_SONGS: IllitSong[] = [
  s("news-chankapana", "チャンカパーナ", "チャンカパーナ", 2012, "A minor (推定)", 130, 260, "/news-audio/chankapana.opus.b64", "/news-audio/chankapana.jpg", 2),
  s("news-weeeek", "weeeek", "weeeek", 2007, "Ab major (推定)", 110, 231, "/news-audio/weeeek.opus.b64", "/news-audio/weeeek.jpg"),
  s("news-koi-wo-shiranai-kimi-e", "恋を知らない君へ", "恋を知らない君へ", 2016, "D major (推定)", 128, 274, "/news-audio/koi-wo-shiranai-kimi-e.opus.b64", "/news-audio/koi-wo-shiranai-kimi-e.jpg", 2),
  s("news-emma", "EMMA", "EMMA", 2017, "G minor (推定)", 131, 236, "/news-audio/emma.opus.b64", "/news-audio/emma.jpg", 1),
];

// 推定メモ (クロマ推定で、出典が見つからず表示用の推定値を使っている曲):
// チャンカパーナ (A minor)・weeeek (Ab major) のキー。
// 期待する音源ファイル名 (public/news-audio/):
// chankapana.opus.b64, weeeek.opus.b64
