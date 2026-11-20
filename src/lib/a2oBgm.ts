// A2O MAY の曲一覧 (原曲音源のみ。シンセデータは無い)。
// A2O MAY は A2O Entertainment (イ・スマン設立) の5人組ガールグループ。
// デビュー曲 Under My Skin (A2O) (2024-12-20)、2nd デジタルシングル
// BOSS (2025-04-25)、3rd デジタルシングル B.B.B (Bigger Badder Better)
// (2025-08-15) の代表的なタイトル曲 3 曲を収録。
// BOSS・B.B.B は BPM の倍速グリッド (220/216) と等速 (110/108) の
// バリアント試験で等速を採用 (EASY/NORMAL が等速で明確に良く、
// 自己相関も 110.0/107.9 と等速を示した)。
// キーはクロマ推定のため (推定) 付き。
// 曲 id は "a2o-<曲名>"。音源ファイルは public/a2o-audio/<曲名>.opus.b64。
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

export const A2O_SONGS: IllitSong[] = [
  s("a2o-boss", "BOSS", "BOSS", 2025, "A minor (推定)", 110, 176, "/a2o-audio/boss.opus.b64", "/a2o-audio/boss.jpg"),
  s("a2o-under-my-skin", "Under My Skin (A2O)", "Under My Skin", 2024, "Eb minor (推定)", 100, 214, "/a2o-audio/under-my-skin.opus.b64", "/a2o-audio/under-my-skin.jpg"),
  s("a2o-bbb", "B.B.B (Bigger Badder Better) (feat. A2O LTG)", "B.B.B (Bigger Badder Better)", 2025, "A minor (推定)", 108, 216, "/a2o-audio/bbb.opus.b64", "/a2o-audio/bbb.jpg"),
  s("a2o-love-got-me-ooh", "Love Got Me Ooh", "Love Got Me Ooh", 2026, "Ab minor (推定)", 196, 174, "/a2o-audio/love-got-me-ooh.opus.b64", "/a2o-audio/love-got-me-ooh.jpg"),
  s("a2o-bad-habits-tonite", "BAD HABITS TONITE", "BAD HABITS TONITE", 2025, "F major (推定)", 118, 190, "/a2o-audio/bad-habits-tonite.opus.b64", "/a2o-audio/bad-habits-tonite.jpg"),
];

// 推定メモ (クロマ推定で、出典が見つからず表示用の推定値を使っている曲):
// BOSS (A minor)、Under My Skin (Eb minor)、B.B.B (A minor) のキーと、
// BOSS・B.B.B の BPM (110・108 は等速グリッド値)。
// 期待する音源ファイル名 (public/a2o-audio/):
// boss.opus.b64, under-my-skin.opus.b64, bbb.opus.b64
