// RIIZE の曲一覧 (原曲音源のみ。シンセデータは無い)。
// 「Love 119」(2024、アルバム『RIIZING』収録、韓国語版)。
// BPM 99・キー A♭ major は Wikipedia の公開データで確認済み。
// 曲 id は "riize-<曲名>"。音源ファイルは public/riize-audio/<曲名>.opus.b64。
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

export const RIIZE_SONGS: IllitSong[] = [
  s("riize-love-119", "Love 119", "RIIZING", 2024, "Ab major", 99, 174, "/riize-audio/love-119.opus.b64", "/riize-audio/love-119.jpg"),
  // 2026-11-25 追加 (support-ticket cmwvjrdik B班): Get A Guitar は韓国語版
  // (公式 RIIZE チャンネルは English Version しか出さないため、[AUDIO] 投稿から
  // 取得し Whisper (ko 0.97) で韓国語版であることを確認)。BPM・キー 110・A♭ major
  // は tunebat / Wikipedia の公開データ。Boom Boom Bass: F minor・117 BPM
  // (codexery)。Siren: C♯ major・105 BPM (Wikipedia)。
  s("riize-get-a-guitar", "Get A Guitar", "Get A Guitar", 2023, "A♭ major", 110, 160, "/riize-audio/get-a-guitar.opus.b64", "/riize-audio/get-a-guitar.jpg"),
  s("riize-boom-boom-bass", "Boom Boom Bass", "RIIZING", 2024, "F minor", 117, 153, "/riize-audio/boom-boom-bass.opus.b64", "/riize-audio/boom-boom-bass.jpg"),
  s("riize-siren", "Siren", "Siren", 2024, "C♯ major", 105, 148, "/riize-audio/siren.opus.b64", "/riize-audio/siren.jpg"),
  s("riize-talk-saxy", "Talk Saxy", "Talk Saxy", 2023, "Bb major (推定)", 89, 191, "/riize-audio/talk-saxy.opus.b64", "/riize-audio/talk-saxy.jpg", 1),
  s("riize-insomnia", "Insomnia", "Insomnia", 2026, "A major (推定)", 144, 200, "/riize-audio/insomnia.opus.b64", "/riize-audio/insomnia.jpg", 1),
];
