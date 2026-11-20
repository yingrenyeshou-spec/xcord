// H2H (Hearts2Hearts) の曲一覧 (原曲音源のみ。シンセデータは無い)。
// audioFile がある曲だけ原曲で再生できる。無い曲は「ダウンロード待ち」。
// 収録曲はデビューシングル The Chase (2025-02-24)、デジタルシングル
// STYLE (2025-06-18)、1st ミニアルバム FOCUS (2025-10-20) の全曲、
// デジタルシングル RUDE! (2026-02-20)、2nd ミニアルバム Lemon Tang
// (2026-06-22) のタイトル曲、コラボシングル Moonride (2026-09-09)、
// デジタルシングル ICONIC HEART (Korean Ver.) (2026-10-05)、
// 1st Japan Single『ICONIC HEART』(2026-08-12: ICONIC HEART 日本語版 +
// Lemon Tang / RUDE! の日本語版 3 曲)、Catch! Teenieping ED「Candy Box Lover」
// (2026-10-11)。日本語版は韓国版と同じインスト (キー・BPM は韓国版と同じ)。
// 並びは人気順 (Spotify 累計・YouTube 再生数・Circle チャート・デイリー再生数)。
// キー・テンポは tunebat で検証済みの曲と、未確認 (推定) の曲がある。
// BPM が推定の曲はファイル末尾の推定メモに列挙。
// 曲 id は "h2h-<曲名>"。音源ファイルは public/h2h-audio/<曲名>.opus.b64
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

export const H2H_SONGS: IllitSong[] = [
  // 人気順 (2026-11-18 時点)。
  // RUDE! Spotify 199M・YouTube 158M / STYLE 143M・80M /
  // FOCUS 104M・61M (デイリー 186k で The Chase を上回るため 3 位) /
  // The Chase 141M・46M / Lemon Tang YouTube 54M・Circle 4 位 /
  // Pretty Please 20M / ICONIC HEART 16M / Moonride チャート入り /
  // 以下 FOCUS 収録の B サイド (アルバム曲順) / Butterflies 6M。
  s("h2h-rude", "RUDE!", "Lemon Tang", 2026, "F♯ minor", 128, 200, "/h2h-audio/rude.opus.b64", "/h2h-audio/rude.jpg"),
  s("h2h-rude-jp", "RUDE! (Japanese Ver.)", "ICONIC HEART", 2026, "F♯ minor", 128, 196, "/h2h-audio/rude-jp.opus.b64", "/h2h-audio/rude-jp.jpg"),
  s("h2h-style", "STYLE", "FOCUS", 2025, "C major (推定)", 122, 210, "/h2h-audio/style.opus.b64", "/h2h-audio/style.jpg", 2),
  s("h2h-focus", "FOCUS", "FOCUS", 2025, "E minor", 130, 177, "/h2h-audio/focus.opus.b64", "/h2h-audio/focus.jpg"),
  s("h2h-the-chase", "The Chase", "The Chase", 2025, "D minor (推定)", 120, 179, "/h2h-audio/the-chase.opus.b64", "/h2h-audio/the-chase.jpg"),
  s("h2h-lemon-tang", "Lemon Tang", "Lemon Tang", 2026, "C♯ minor", 125, 163, "/h2h-audio/lemon-tang.opus.b64", "/h2h-audio/lemon-tang.jpg"),
  s("h2h-lemon-tang-jp", "Lemon Tang (Japanese Ver.)", "ICONIC HEART", 2026, "C♯ minor", 125, 161, "/h2h-audio/lemon-tang-jp.opus.b64", "/h2h-audio/lemon-tang-jp.jpg"),
  s("h2h-pretty-please", "Pretty Please", "FOCUS", 2025, "F minor", 204, 204, "/h2h-audio/pretty-please.opus.b64", "/h2h-audio/pretty-please.jpg"),
  s("h2h-iconic-heart", "ICONIC HEART", "ICONIC HEART", 2026, "A major", 150, 189, "/h2h-audio/iconic-heart.opus.b64", "/h2h-audio/iconic-heart.jpg"),
  s("h2h-iconic-heart-jp", "ICONIC HEART (Japanese Ver.)", "ICONIC HEART", 2026, "A major", 150, 189, "/h2h-audio/iconic-heart-jp.opus.b64", "/h2h-audio/iconic-heart-jp.jpg"),
  s("h2h-moonride", "Moonride", "Moonride", 2026, "C major", 129, 175, "/h2h-audio/moonride.opus.b64", "/h2h-audio/moonride.jpg"),
  s("h2h-apple-pie", "Apple Pie", "FOCUS", 2025, "B minor", 110, 186, "/h2h-audio/apple-pie.opus.b64", "/h2h-audio/apple-pie.jpg"),
  s("h2h-flutter", "Flutter", "FOCUS", 2025, "D major (推定)", 120, 185, "/h2h-audio/flutter.opus.b64", "/h2h-audio/flutter.jpg"),
  s("h2h-blue-moon", "Blue Moon", "FOCUS", 2025, "A♭ major", 95, 177, "/h2h-audio/blue-moon.opus.b64", "/h2h-audio/blue-moon.jpg"),
  s("h2h-butterflies", "Butterflies", "The Chase", 2025, "C♯ minor", 88, 177, "/h2h-audio/butterflies.opus.b64", "/h2h-audio/butterflies.jpg"),
  s("h2h-candy-box-lover", "Candy Box Lover", "Candy Box Lover", 2026, "A minor (推定)", 128, 175, "/h2h-audio/candy-box-lover.opus.b64", "/h2h-audio/candy-box-lover.jpg"),
  s("h2h-baby-steps", "Baby Steps", "Lemon Tang", 2026, "A minor (推定)", 142, 171, "/h2h-audio/baby-steps.opus.b64", "/h2h-audio/baby-steps.jpg"),
  s("h2h-next-chapter", "Next Chapter", "Next Chapter", 2026, "A minor (推定)", 133, 179, "/h2h-audio/next-chapter.opus.b64", "/h2h-audio/next-chapter.jpg"),
];

// 推定メモ (出典が見つからず、表示用の推定値を使っている曲):
// The Chase: キー D minor・BPM 120 ともに推定。STYLE: キー C major・
// BPM 122 ともに推定。Flutter: キー D major・BPM 120 ともに推定。
// その他の曲のキー・BPM は tunebat で検証済み。Candy Box Lover の
// キー A minor は推定 (BPM 128 は実音声のオンセット一致で確認)。長さは公式トラック
// リスト (Deezer) 通り。The Chase 2:58、Butterflies 2:57、
// STYLE 3:29、FOCUS 2:57、Apple Pie 3:06、Pretty Please 3:24、
// Flutter 3:05、Blue Moon 2:57、RUDE! 3:20、Lemon Tang 2:43、
// ICONIC HEART 3:09、Moonride 2:56。
// 期待する音源ファイル名 (public/h2h-audio/):
// the-chase.opus.b64, butterflies.opus.b64, style.opus.b64,
// focus.opus.b64, apple-pie.opus.b64, pretty-please.opus.b64,
// flutter.opus.b64, blue-moon.opus.b64, rude.opus.b64,
// lemon-tang.opus.b64, iconic-heart.opus.b64, moonride.opus.b64,
// iconic-heart-jp.opus.b64, lemon-tang-jp.opus.b64, rude-jp.opus.b64,
// candy-box-lover.opus.b64
