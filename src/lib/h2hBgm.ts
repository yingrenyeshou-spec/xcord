// H2H (Hearts2Hearts) の曲一覧 (原曲音源のみ。シンセデータは無い)。
// audioFile がある曲だけ原曲で再生できる。無い曲は「ダウンロード待ち」。
// 収録曲はデビューシングル The Chase (2025-02-24) と 1st ミニアルバム
// FOCUS (2025-10-20) の全曲。FOCUS の長さは公式トラックリスト通り。
// キー・テンポは未確認のためすべて推定 (ファイル末尾の推定メモを参照)。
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
  };
}

export const H2H_SONGS: IllitSong[] = [
  s("h2h-the-chase", "The Chase", "The Chase", 2025, "D minor (推定)", 120, undefined, "/h2h-audio/the-chase.opus.b64"),
  s("h2h-butterflies", "Butterflies", "The Chase", 2025, "G major (推定)", 112, undefined, "/h2h-audio/butterflies.opus.b64"),
  s("h2h-style", "STYLE", "FOCUS", 2025, "C major (推定)", 122, 209, "/h2h-audio/style.opus.b64"),
  s("h2h-focus", "FOCUS", "FOCUS", 2025, "A minor (推定)", 122, 177, "/h2h-audio/focus.opus.b64"),
  s("h2h-apple-pie", "Apple Pie", "FOCUS", 2025, "F major (推定)", 110, 186),
  s("h2h-pretty-please", "Pretty Please", "FOCUS", 2025, "C major (推定)", 108, 204, "/h2h-audio/pretty-please.opus.b64"),
  s("h2h-flutter", "Flutter", "FOCUS", 2025, "D major (推定)", 120, 185),
  s("h2h-blue-moon", "Blue Moon", "FOCUS", 2025, "E minor (推定)", 96, 177),
];

// 推定メモ (出典が見つからず、表示用の推定値を使っている曲):
// 全曲のキー・BPM が推定。長さは FOCUS 収録曲のみ公式トラックリスト通り
// (FOCUS 2:57、Apple Pie 3:06、Pretty Please 3:24、Flutter 3:05、
// Blue Moon 2:57、STYLE 3:29)。The Chase・Butterflies の長さは未記入。
// 期待する音源ファイル名 (public/h2h-audio/):
// the-chase.opus.b64, butterflies.opus.b64, style.opus.b64,
// focus.opus.b64, apple-pie.opus.b64, pretty-please.opus.b64,
// flutter.opus.b64, blue-moon.opus.b64
