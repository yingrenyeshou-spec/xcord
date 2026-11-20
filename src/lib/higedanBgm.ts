// Official髭男dism の曲一覧 (原曲音源のみ。シンセデータは無い)。
// Official髭男dism は 2012 年結成の 4 人組バンド (藤原聡 / 小笹大輔 /
// 楢崎誠 / 松浦匡希)。2026-11-20 に人気曲 16 曲を追加 (Pretender /
// Subtitle / I LOVE... / 115万キロのフィルム / ミックスナッツ / 宿命 /
// Cry Baby / イエスタデイ / ノーダウト / TATTOO / Laughter / Universe /
// HELLO / SOULSOUP / Chessboard / Anarchy)。
// 追加 16 曲の BPM・offset は実音声から実測 (flux 集中度 + 残差 + LRC アンカーの
// 総合判定。方法D 単独では cry-baby・tattoo・soul-soup などが誤位相だった。
// SOULSOUP は BPM 72 ではなく 144 (conc 1.522 vs 1.268、db も一致)。
// Chessboard は BPM 82 を採用 (自己相関 82 > 164、演奏性)。
// 13 曲は音源 .b64 が 5.2MB 超のため .part1/.part2 に分割)。
// キーはクロマ推定のため (推定) 付き。
// 曲 id は "higedan-<曲名>"。音源ファイルは public/higedan-audio/<曲名>.opus.b64。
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

export const HIGEDAN_SONGS: IllitSong[] = [
  s("higedan-pretender", "Pretender", "Traveler", 2019, "A♭ major (推定)", 92, 336, "/higedan-audio/pretender.opus.b64", "/higedan-audio/pretender.jpg", 2),
  s("higedan-subtitle", "Subtitle", "Editorial", 2022, "B♭ minor (推定)", 130, 306, "/higedan-audio/subtitle.opus.b64", "/higedan-audio/subtitle.jpg", 2),
  s("higedan-i-love", "I LOVE...", "Editorial", 2020, "A major (推定)", 129, 288, "/higedan-audio/i-love.opus.b64", "/higedan-audio/i-love.jpg", 2),
  s("higedan-115man-kiro-no-film", "115万キロのフィルム", "エスカパレード", 2018, "B♭ major (推定)", 97, 324, "/higedan-audio/115man-kiro-no-film.opus.b64", "/higedan-audio/115man-kiro-no-film.jpg", 2),
  s("higedan-mixed-nuts", "ミックスナッツ", "Editorial", 2022, "F♯ minor (推定)", 150, 229, "/higedan-audio/mixed-nuts.opus.b64", "/higedan-audio/mixed-nuts.jpg"),
  s("higedan-shukumei", "宿命", "Traveler", 2019, "A minor (推定)", 109.3, 283, "/higedan-audio/shukumei.opus.b64", "/higedan-audio/shukumei.jpg", 2),
  s("higedan-cry-baby", "Cry Baby", "Editorial", 2021, "F major (推定)", 100, 240, "/higedan-audio/cry-baby.opus.b64", "/higedan-audio/cry-baby.jpg"),
  s("higedan-yesterday", "イエスタデイ", "Traveler", 2019, "B♭ minor (推定)", 130, 300, "/higedan-audio/yesterday.opus.b64", "/higedan-audio/yesterday.jpg", 2),
  s("higedan-no-doubt", "ノーダウト", "エスカパレード", 2018, "D major (推定)", 150, 199, "/higedan-audio/no-doubt.opus.b64", "/higedan-audio/no-doubt.jpg"),
  s("higedan-tattoo", "TATTOO", "Rejoice", 2023, "A minor (推定)", 97, 296, "/higedan-audio/tattoo.opus.b64", "/higedan-audio/tattoo.jpg", 2),
  s("higedan-laughter", "Laughter", "Editorial", 2020, "E major (推定)", 120, 380, "/higedan-audio/laughter.opus.b64", "/higedan-audio/laughter.jpg", 2),
  s("higedan-universe", "Universe", "Editorial", 2021, "F minor (推定)", 93, 334, "/higedan-audio/universe.opus.b64", "/higedan-audio/universe.jpg", 2),
  s("higedan-hello", "HELLO", "Editorial", 2020, "E major (推定)", 127, 294, "/higedan-audio/hello.opus.b64", "/higedan-audio/hello.jpg", 2),
  s("higedan-soul-soup", "SOULSOUP", "Rejoice", 2023, "D major (推定)", 144, 314, "/higedan-audio/soul-soup.opus.b64", "/higedan-audio/soul-soup.jpg", 2),
  s("higedan-chessboard", "Chessboard", "Editorial", 2021, "G major (推定)", 82, 346, "/higedan-audio/chessboard.opus.b64", "/higedan-audio/chessboard.jpg", 2),
  s("higedan-anarchy", "Anarchy", "Editorial", 2022, "C major (推定)", 134, 267, "/higedan-audio/anarchy.opus.b64", "/higedan-audio/anarchy.jpg", 2),
];
