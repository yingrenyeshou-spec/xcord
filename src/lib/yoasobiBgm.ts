// YOASOBI の曲一覧 (原曲音源のみ。シンセデータは無い)。
// 「アイドル」(2023、TVアニメ『推しの子』OP、アルバム『THE BOOK 3』収録)。
// BPM 166 は公開データと実音声の測定が一致。キーは実音声からの推定。
// 曲 id は "yoasobi-<曲名>"。音源ファイルは public/yoasobi-audio/<曲名>.opus.b64。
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

export const YOASOBI_SONGS: IllitSong[] = [
  s("yoasobi-idol", "アイドル", "THE BOOK 3", 2023, "A minor (推定)", 166, 213, "/yoasobi-audio/idol.opus.b64", "/yoasobi-audio/idol.jpg"),
  s("yoasobi-yoru-ni-kakeru", "夜に駆ける", "夜に駆ける", 2019, "C minor (推定)", 130, 261, "/yoasobi-audio/yoru-ni-kakeru.opus.b64", "/yoasobi-audio/yoru-ni-kakeru.jpg", 2),
  s("yoasobi-gunjou", "群青", "群青", 2020, "Bb major (推定)", 135, 248, "/yoasobi-audio/gunjou.opus.b64", "/yoasobi-audio/gunjou.jpg", 2),
  s("yoasobi-yuusha", "勇者", "勇者", 2023, "D minor (推定)", 208, 204, "/yoasobi-audio/yuusha.opus.b64", "/yoasobi-audio/yuusha.jpg", 1),
];
