import { getMusicSong, type MusicSong } from "@/lib/musicLibrary";
import { MV_ENTRIES } from "@/lib/mvLibrary";

/** MV一覧の並びを mvLibrary の定義順に保ち、対応する音楽データだけ返す。 */
export function getMvSongs(): MusicSong[] {
  const songs: MusicSong[] = [];
  for (const entry of MV_ENTRIES) {
    // ILLIT は mvLibrary が "illit-magnetic"、musicLibrary が "magnetic" のため、
    // 接頭辞を外した ID でも探す。
    const song =
      getMusicSong(entry.songId) ??
      getMusicSong(entry.songId.replace(/^illit-/, ""));
    if (song) songs.push(song);
  }
  return songs;
}
