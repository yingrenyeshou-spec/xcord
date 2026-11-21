// Vaundy の曲一覧 (原曲音源のみ。シンセデータは無い)。
// 「しわあわせ」(2021)。キー F major・BPM 80 は公開データで確認済み。
// 曲 id は "vaundy-<曲名>"。音源ファイルは public/vaundy-audio/<曲名>.opus.b64。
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

export const VAUNDY_SONGS: IllitSong[] = [
  s("vaundy-shiawase", "しわあわせ", "しわあわせ", 2021, "F major", 80, 255, "/vaundy-audio/shiawase.opus.b64", "/vaundy-audio/shiawase.jpg", 2),
  s("vaundy-kaiju-no-hanauta", "怪獣の花唄", "strobo", 2020, "D major (推定)", 150, 225, "/vaundy-audio/kaiju-no-hanauta.opus.b64", "/vaundy-audio/kaiju-no-hanauta.jpg"),
  s("vaundy-odori-ko", "踊り子", "replica", 2021, "G major (推定)", 157, 245, "/vaundy-audio/odori-ko.opus.b64", "/vaundy-audio/odori-ko.jpg"),
  s("vaundy-fukakouryoku", "不可幸力", "strobo", 2020, "A minor (推定)", 94, 201, "/vaundy-audio/fukakouryoku.opus.b64", "/vaundy-audio/fukakouryoku.jpg"),
  s("vaundy-napori", "napori", "strobo", 2020, "B major", 130, 204, "/vaundy-audio/napori.opus.b64", "/vaundy-audio/napori.jpg"),
  s("vaundy-hanauranai", "花占い", "replica", 2021, "F major (推定)", 135, 236, "/vaundy-audio/hanauranai.opus.b64", "/vaundy-audio/hanauranai.jpg"),
  s("vaundy-tokyo-flash", "東京フラッシュ", "strobo", 2019, "F♯ minor (推定)", 110.3, 262, "/vaundy-audio/tokyo-flash.opus.b64", "/vaundy-audio/tokyo-flash.jpg", 2),
  s("vaundy-time-paradox", "タイムパラドックス", "タイムパラドックス", 2024, "D major (推定)", 82, 285, "/vaundy-audio/time-paradox.opus.b64", "/vaundy-audio/time-paradox.jpg", 2),
  s("vaundy-sonna-bitter-na-hanashi", "そんなbitterな話", "replica", 2023, "A major", 178, 302, "/vaundy-audio/sonna-bitter-na-hanashi.opus.b64", "/vaundy-audio/sonna-bitter-na-hanashi.jpg", 2),
  s("vaundy-koikaze-ni-nosete", "恋風邪にのせて", "replica", 2022, "F♯ minor", 118, 302, "/vaundy-audio/koikaze-ni-nosete.opus.b64", "/vaundy-audio/koikaze-ni-nosete.jpg", 2),
  s("vaundy-chainsaw-blood", "CHAINSAW BLOOD", "replica", 2022, "E minor (推定)", 147, 227, "/vaundy-audio/chainsaw-blood.opus.b64", "/vaundy-audio/chainsaw-blood.jpg"),
  s("vaundy-nakijizo", "泣き地蔵", "replica", 2021, "A minor (推定)", 120, 163, "/vaundy-audio/nakijizo.opus.b64", "/vaundy-audio/nakijizo.jpg"),
];
