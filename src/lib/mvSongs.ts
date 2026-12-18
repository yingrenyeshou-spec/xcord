// MV がある曲の一覧 (MV_ENTRIES の順)。曲データがないものは除く。
// MvShelf (シェルフ UI) から切り離したのは、ミニプレイヤーが一覧だけのために
// MvPlayer 本体まで静的 import しないようにするため (2026-12-19 軽量化残件)。
import { MV_ENTRIES } from "./mvLibrary";
import { getMusicSong, type MusicSong } from "./musicLibrary";

export function getMvSongs(): MusicSong[] {
  const out: MusicSong[] = [];
  for (const e of MV_ENTRIES) {
    // ILLIT は mvLibrary が "illit-magnetic"、musicLibrary が "magnetic" のため
    // 接頭辞を外した ID でも探す (getMvEntry の正規化と対になる処理)。
    const s = getMusicSong(e.songId) ?? getMusicSong(e.songId.replace(/^illit-/, ""));
    if (s) out.push(s);
  }
  return out;
}
