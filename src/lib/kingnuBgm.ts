// King Gnu の曲一覧 (原曲音源のみ。シンセデータは無い)。
// 2026-11-21 に人気曲 10 曲を追加 (SPECIALZ / 白日 / 一途 / 逆夢 /
// カメレオン / 飛行艇 / Teenager Forever / Prayer X / 傘 / どろん)。
// Spotify 再生回数 (kworb 2026-11-19): SPECIALZ 412.7M / 白日 276.0M /
// 一途 192.5M / 逆夢 172.3M / カメレオン 158.3M / 飛行艇 115.1M /
// Teenager Forever 91.9M / Prayer X 84.1M / 傘 63.5M / どろん 57.6M。
// 追加 10 曲の BPM・offset は実音声から実測 (flux 集中度 + 残差 + LRC アンカーの
// 総合判定。Teenager Forever はスキャン230が8分グリッドの倍で115を採用、
// 白日はスキャン186が94の倍、逆夢は公表83〜91にばらつきがあり89は暫定)。
// 逆夢・白日・飛行艇の 3 曲は音源 .b64 が 5MB 超のため .part1/.part2 に分割。
// durationSec はファイル長を四捨五入したもの (Bgm/譜面の表示用)。
// RHYTHM_DATA_FIXES には実測の durationSec (最後の強いビート) + offsetMs を入れる。
// キーは公表値優先、公表が割れている曲はクロマ推定に (推定) 付き。
// 曲 id は "kingnu-<曲名>"。音源ファイルは public/kingnu-audio/<曲名>.opus.b64。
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

export const KINGNU_SONGS: IllitSong[] = [
  s("kingnu-specialz", "SPECIALZ", "THE GREATEST UNKNOWN", 2023, "F# minor", 117, 239, "/kingnu-audio/specialz.opus.b64", "/kingnu-audio/specialz.jpg"),
  s("kingnu-hakujitsu", "白日", "Sympa", 2019, "D♭ major", 94, 276, "/kingnu-audio/hakujitsu.opus.b64", "/kingnu-audio/hakujitsu.jpg", 2),
  s("kingnu-ichizu", "一途", "THE GREATEST UNKNOWN", 2021, "D major", 160, 191, "/kingnu-audio/ichizu.opus.b64", "/kingnu-audio/ichizu.jpg"),
  s("kingnu-sakayume", "逆夢", "THE GREATEST UNKNOWN", 2021, "F# minor (推定)", 89, 308, "/kingnu-audio/sakayume.opus.b64", "/kingnu-audio/sakayume.jpg", 2),
  s("kingnu-chameleon", "カメレオン", "THE GREATEST UNKNOWN", 2022, "C major", 80, 192, "/kingnu-audio/chameleon.opus.b64", "/kingnu-audio/chameleon.jpg"),
  s("kingnu-hikoutei", "飛行艇", "CEREMONY", 2019, "F# minor (推定)", 80, 261, "/kingnu-audio/hikoutei.opus.b64", "/kingnu-audio/hikoutei.jpg", 2),
  s("kingnu-teenager-forever", "Teenager Forever", "CEREMONY", 2019, "C major", 115, 189, "/kingnu-audio/teenager-forever.opus.b64", "/kingnu-audio/teenager-forever.jpg"),
  s("kingnu-prayer-x", "Prayer X", "Sympa", 2018, "B major", 174, 195, "/kingnu-audio/prayer-x.opus.b64", "/kingnu-audio/prayer-x.jpg"),
  s("kingnu-kasa", "傘", "CEREMONY", 2019, "G minor", 105, 203, "/kingnu-audio/kasa.opus.b64", "/kingnu-audio/kasa.jpg"),
  s("kingnu-doron", "どろん", "CEREMONY", 2020, "C minor", 120, 183, "/kingnu-audio/doron.opus.b64", "/kingnu-audio/doron.jpg"),
];
