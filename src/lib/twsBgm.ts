// TWS の曲一覧 (原曲音源のみ。シンセデータは無い)。
// シングル『TO US』(2026-11-02) 収録「Call My Name」。
// BPM 166 は実音声のオンセット一致で確認 (83 では NORMAL 75.9% に対し
// 166 では 87.0%)。キーは実音声からの推定。曲 id は "tws-<曲名>"。
// 音源ファイルは public/tws-audio/<曲名>.opus.b64。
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

export const TWS_SONGS: IllitSong[] = [
  s("tws-call-my-name", "Call My Name", "TO US", 2026, "E major (推定)", 166, 158, "/tws-audio/call-my-name.opus.b64", "/tws-audio/call-my-name.jpg"),
  s("tws-overdrive", "OVERDRIVE", "play hard", 2025, "Eb major (推定)", 104, 160, "/tws-audio/overdrive.opus.b64", "/tws-audio/overdrive.jpg"),
  // 2026-11-25 追加 (support-ticket cmwvjrdik B班): plot twist はデビュー曲
  // (Sparkling Blue, 2024)。BPM 112・キー F major は songbpm の公開データで確認。
  // If I'm S, Can You Be My N? は SUMMER BEAT! (2024)。BPM 118 は実音声の
  // オンセット自己相関で実測。キーは推定。
  s("tws-plot-twist", "plot twist", "Sparkling Blue", 2024, "F major", 112, 152, "/tws-audio/plot-twist.opus.b64", "/tws-audio/plot-twist.jpg"),
  s("tws-if-im-s", "If I'm S, Can You Be My N?", "SUMMER BEAT!", 2024, "C major (推定)", 118, 168, "/tws-audio/if-im-s.opus.b64", "/tws-audio/if-im-s.jpg"),
  s("tws-hajimemashite", "はじめまして", "はじめまして", 2024, "D major (推定)", 113, 184, "/tws-audio/hajimemashite.opus.b64", "/tws-audio/hajimemashite.jpg", 1),
];
