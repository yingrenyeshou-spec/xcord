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

export const NEWJEANS_SONGS: IllitSong[] = [
  // 人気順 (Spotify 累計再生数、2026-11-18 時点の報道値)。
  // OMG 995M / Ditto 987M / Super Shy 924M / Hype Boy 811M /
  // Attention 600M / New Jeans 571M / ETA 500M / Cookie 355M /
  // How Sweet 315M / Hurt 305M / Cool With You 300M+ / GODS 283M /
  // Supernatural 200M+ / ASAP 200M+ / Get Up 100M+ / Bubble Gum 100M+ /
  // Right Now 100M+ / Zero 100M+。
  s("newjeans-omg", "OMG", "OMG", 2023, "D minor", 127, 212, "/newjeans-audio/omg.opus.b64", "/newjeans-audio/omg.jpg"),
  s("newjeans-ditto", "Ditto", "Ditto", 2022, "G♭ minor", 134, 190, "/newjeans-audio/ditto.opus.b64", "/newjeans-audio/ditto.jpg"),
  s("newjeans-super-shy", "Super Shy", "Get Up", 2023, "F minor", 150, 155, "/newjeans-audio/super-shy.opus.b64", "/newjeans-audio/super-shy.jpg"),
  s("newjeans-hype-boy", "Hype Boy", "New Jeans", 2022, "E minor", 100, 176, "/newjeans-audio/hype-boy.opus.b64", "/newjeans-audio/hype-boy.jpg"),
  s("newjeans-attention", "Attention", "New Jeans", 2022, "B♭ minor", 105, 178, "/newjeans-audio/attention.opus.b64", "/newjeans-audio/attention.jpg"),
  // New Jeans: 音源なし (MV にセリフ・寸劇区間が混ざり、公式の純粋な音源が
  // 見つからなかったため未配線。カバーのみ)。曲自体は人気 6 位のため
  // リストには入れる。
  s("newjeans-new-jeans", "New Jeans", "Get Up", 2023, "E minor", 134, 109, undefined, "/newjeans-audio/new-jeans.jpg"),
  s("newjeans-eta", "ETA", "Get Up", 2023, "D minor (推定)", 130, 151, "/newjeans-audio/eta.opus.b64", "/newjeans-audio/eta.jpg"),
  s("newjeans-cookie", "Cookie", "New Jeans", 2022, "C major", 157, 234, "/newjeans-audio/cookie.opus.b64", "/newjeans-audio/cookie.jpg", 2),
  s("newjeans-how-sweet", "How Sweet", "How Sweet", 2024, "B♭ minor", 120, 237, "/newjeans-audio/how-sweet.opus.b64", "/newjeans-audio/how-sweet.jpg", 2),
  s("newjeans-hurt", "Hurt", "New Jeans", 2022, "B♭ minor", 180, 174, "/newjeans-audio/hurt.opus.b64", "/newjeans-audio/hurt.jpg"),
  s("newjeans-cool-with-you", "Cool With You", "Get Up", 2023, "A minor (推定)", 100, 147, "/newjeans-audio/cool-with-you.opus.b64", "/newjeans-audio/cool-with-you.jpg"),
  s("newjeans-gods", "GODS", "GODS", 2023, "D♯ minor", 146, 222, "/newjeans-audio/gods.opus.b64", "/newjeans-audio/gods.jpg"),
  s("newjeans-supernatural", "Supernatural", "Supernatural", 2024, "B♭ minor", 109, 191, "/newjeans-audio/supernatural.opus.b64", "/newjeans-audio/supernatural.jpg"),
  s("newjeans-asap", "ASAP", "Get Up", 2023, "C minor", 130, 134, "/newjeans-audio/asap.opus.b64", "/newjeans-audio/asap.jpg"),
  s("newjeans-get-up", "Get Up", "Get Up", 2023, "F major", 85, 37, "/newjeans-audio/get-up.opus.b64", "/newjeans-audio/get-up.jpg"),
  s("newjeans-bubble-gum", "Bubble Gum", "How Sweet", 2024, "F♯ minor", 105, 221, "/newjeans-audio/bubble-gum.opus.b64", "/newjeans-audio/bubble-gum.jpg"),
  s("newjeans-right-now", "Right Now", "Supernatural", 2024, "D♯ minor", 172, 175, "/newjeans-audio/right-now.opus.b64", "/newjeans-audio/right-now.jpg"),
  s("newjeans-zero", "Zero", "Zero", 2023, "C♯ minor", 172, 156, "/newjeans-audio/zero.opus.b64", "/newjeans-audio/zero.jpg"),
];

// 推定メモ (出典が見つからず、表示用の推定値を使っている曲):
// ETA: キー D minor・BPM 130 ともに推定。Cool With You: キー A minor・
// BPM 100 ともに推定。
// 期待する音源ファイル名 (public/newjeans-audio/):
// attention.opus.b64, hype-boy.opus.b64, ditto.opus.b64, omg.opus.b64,
// super-shy.opus.b64, eta.opus.b64, cool-with-you.opus.b64,
// how-sweet.opus.b64, bubble-gum.opus.b64, supernatural.opus.b64,
// right-now.opus.b64, cookie.opus.b64, hurt.opus.b64, gods.opus.b64,
// asap.opus.b64, get-up.opus.b64, zero.opus.b64
// (new-jeans.opus.b64 は無し: MV にセリフ・寸劇区間が混ざり、公式の
// 純粋な音源が見つからなかったため未配線)
