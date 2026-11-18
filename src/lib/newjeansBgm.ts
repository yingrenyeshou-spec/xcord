// NewJeans の曲一覧 (原曲音源のみ。シンセデータは無い)。
// audioFile がある曲だけ原曲で再生できる。無い曲は「ダウンロード待ち」。
// キー・テンポは Hooktheory / Music Gateway の公開データで検証済みの曲と、
// 未確認 (推定) の曲がある。BPM が推定の曲はファイル末尾の推定メモに列挙。
// 曲 id は "newjeans-<曲名>"。音源ファイルは
// public/newjeans-audio/<曲名>.opus.b64 (ダウンロード担当がその命名で配置する。
// ファイルが着いたらこのファイルに audioFile を付けるだけでミュージック・
// 設定 BGM・リズムゲームから使える)。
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

export const NEWJEANS_SONGS: IllitSong[] = [
  s("newjeans-attention", "Attention", "New Jeans", 2022, "B♭ minor", 105, 180, "/newjeans-audio/attention.opus.b64"),
  s("newjeans-hype-boy", "Hype Boy", "New Jeans", 2022, "E minor", 100, 179, "/newjeans-audio/hype-boy.opus.b64"),
  s("newjeans-ditto", "Ditto", "Ditto", 2022, "G♭ minor", 134, 186, "/newjeans-audio/ditto.opus.b64"),
  s("newjeans-omg", "OMG", "OMG", 2023, "D minor", 127, 212, "/newjeans-audio/omg.opus.b64"),
  s("newjeans-super-shy", "Super Shy", "Get Up", 2023, "F minor", 150, 155, "/newjeans-audio/super-shy.opus.b64"),
  s("newjeans-eta", "ETA", "Get Up", 2023, "D minor (推定)", 130, 151, "/newjeans-audio/eta.opus.b64"),
  s("newjeans-cool-with-you", "Cool With You", "Get Up", 2023, "A minor (推定)", 100, 147, "/newjeans-audio/cool-with-you.opus.b64"),
  s("newjeans-how-sweet", "How Sweet", "How Sweet", 2024, "B♭ minor", 120, 219, "/newjeans-audio/how-sweet.opus.b64"),
  s("newjeans-bubble-gum", "Bubble Gum", "How Sweet", 2024, "F♯ minor", 105, 199, "/newjeans-audio/bubble-gum.opus.b64"),
  s("newjeans-supernatural", "Supernatural", "Supernatural", 2024, "B♭ minor", 109, 191, "/newjeans-audio/supernatural.opus.b64"),
  s("newjeans-right-now", "Right Now", "Supernatural", 2024, "D♯ minor", 172, 175, "/newjeans-audio/right-now.opus.b64"),
  s("newjeans-cookie", "Cookie", "New Jeans", 2022, "C major", 157, 234, "/newjeans-audio/cookie.opus.b64"),
];

// 推定メモ (出典が見つからず、表示用の推定値を使っている曲):
// ETA: キー D minor・BPM 130 ともに推定。Cool With You: キー A minor・
// BPM 100 ともに推定。
// 期待する音源ファイル名 (public/newjeans-audio/):
// attention.opus.b64, hype-boy.opus.b64, ditto.opus.b64, omg.opus.b64,
// super-shy.opus.b64, eta.opus.b64, cool-with-you.opus.b64,
// how-sweet.opus.b64, bubble-gum.opus.b64, supernatural.opus.b64,
// right-now.opus.b64, cookie.opus.b64
