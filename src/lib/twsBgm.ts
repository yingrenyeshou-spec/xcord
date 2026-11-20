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
];
