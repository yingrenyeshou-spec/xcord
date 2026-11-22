// アルバムライブラリ (P1-1)。
// アルバムは Bgm ファイルに実体を足さず、ALL_MUSIC_SONGS から
// (artist, album) で導出する (再設計書 §7 の方針)。
// アルバム ID は encodeURIComponent(`${artist}::${album}`)。
// ルートは /music/album/[albumId]。
import {
  ALL_MUSIC_SONGS,
  getMusicArtist,
  getMusicSong,
  type MusicArtistId,
  type MusicSong,
} from "./musicLibrary";
import { loadPlayHistory } from "./musicDiscovery";

/** アルバム 1 件 (導出データ)。 */
export interface MusicAlbum {
  /** URL 用 ID (encodeURIComponent 済み)。 */
  id: string;
  /** 内部キー `${artist}::${album}`。 */
  key: string;
  artist: MusicArtistId;
  artistName: string;
  /** アルバム名。 */
  album: string;
  /** 収録曲の最大の発売年。 */
  year: number;
  /** 収録曲 (ライブラリ順 = トラック順)。 */
  songs: MusicSong[];
  /** 合計時間 (秒。durationSec が無い曲は 0 として加算)。 */
  totalDurationSec: number;
  /** ジャケット (最初にカバーがある曲のもの)。 */
  cover?: string;
  /** 1 曲だけのシングル。 */
  isSingle: boolean;
}

export function albumIdFor(artist: MusicArtistId, album: string): string {
  return encodeURIComponent(`${artist}::${album}`);
}

export function albumIdForSong(song: MusicSong): string {
  return albumIdFor(song.artist, song.album);
}

function buildAlbum(key: string, songs: MusicSong[]): MusicAlbum {
  const first = songs[0];
  const artist = first.artist;
  return {
    id: albumIdFor(artist, first.album),
    key,
    artist,
    artistName: getMusicArtist(artist).name,
    album: first.album,
    year: songs.reduce((m, s) => Math.max(m, s.year), 0),
    songs,
    totalDurationSec: songs.reduce((sum, s) => sum + (s.durationSec ?? 0), 0),
    cover: songs.find((s) => !!s.cover)?.cover,
    isSingle: songs.length === 1,
  };
}

let albumCache: MusicAlbum[] | null = null;

/** 全アルバム ((artist, album) 順。ライブラリ順)。 */
export function getAllMusicAlbums(): MusicAlbum[] {
  if (albumCache) return albumCache;
  const byKey = new Map<string, MusicSong[]>();
  for (const song of ALL_MUSIC_SONGS) {
    const key = `${song.artist}::${song.album}`;
    const list = byKey.get(key);
    if (list) list.push(song);
    else byKey.set(key, [song]);
  }
  albumCache = [...byKey.entries()].map(([key, songs]) => buildAlbum(key, songs));
  return albumCache;
}

/** アルバム ID (URL エンコード済み・未加工のキーどちらでも) から引く。 */
export function getMusicAlbum(id: string | null | undefined): MusicAlbum | undefined {
  if (!id) return undefined;
  const albums = getAllMusicAlbums();
  const direct = albums.find((a) => a.id === id || a.key === id);
  if (direct) return direct;
  try {
    const decoded = decodeURIComponent(id);
    return albums.find((a) => a.id === decoded || a.key === decoded);
  } catch {
    return undefined;
  }
}

/** 曲が収録されているアルバム。 */
export function getMusicAlbumOfSong(song: MusicSong): MusicAlbum | undefined {
  return getAllMusicAlbums().find((a) => a.key === `${song.artist}::${song.album}`);
}

/** このアーティストのアルバム一覧 (曲数の多い順・同数なら新しい順)。 */
export function getMusicAlbumsByArtist(artistId: MusicArtistId): MusicAlbum[] {
  return getAllMusicAlbums()
    .filter((a) => a.artist === artistId)
    .sort((a, b) => b.songs.length - a.songs.length || b.year - a.year);
}

/** よく聴かれているアルバム順 (再生回数の合計順。同数なら曲数順)。 */
export function getPopularMusicAlbums(limit = 12): MusicAlbum[] {
  const history = loadPlayHistory();
  const plays = new Map<string, number>();
  for (const [id, h] of Object.entries(history)) {
    const song = getMusicSong(id);
    if (!song) continue;
    const key = `${song.artist}::${song.album}`;
    plays.set(key, (plays.get(key) ?? 0) + h.count);
  }
  return [...getAllMusicAlbums()]
    .sort(
      (a, b) =>
        (plays.get(b.key) ?? 0) - (plays.get(a.key) ?? 0) ||
        b.songs.length - a.songs.length,
    )
    .slice(0, limit);
}

/** 合計時間を「1:23:45」/「12:34」形式にする。 */
export function formatAlbumDuration(totalSec: number): string {
  if (!totalSec || totalSec <= 0) return "";
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = Math.floor(totalSec % 60);
  if (h > 0) return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  return `${m}:${String(s).padStart(2, "0")}`;
}

// ---- MIX バージョンのグルーピング (P1-4。簡易版) ----
// タイトル・アルバム名の末尾にあるバージョン表記を剥がして元曲を推定する。
// 例: "Magnetic (Sped Up)" → "Magnetic"、
// "SUPER REAL ME (Sped Up)" → "SUPER REAL ME"、
// "Cherish (My Love) (Remixes)" → "Cherish (My Love)"。
// "(My Love)" のような曲名自体の一部は剥がさない (マーカー一覧に無いため)。
const VERSION_MARKERS = [
  "sped up",
  "sped up ver.",
  "sped up version",
  "slowed + reverb",
  "slowed down",
  "slowed",
  "remix",
  "remixes",
  "instrumental",
  "inst.",
  "inst",
  "holiday",
  "tv size",
  "clean edit",
  "acoustic",
  "live",
  "nightcore",
  "japanese ver.",
  "japanese version",
  "korean ver.",
  "korean version",
  "english ver.",
  "english version",
];

/** 末尾のバージョン表記を剥がした名前 (無ければそのまま)。 */
export function stripVersionSuffix(name: string): string {
  let out = name.trim();
  for (;;) {
    const m = out.match(/\(([^()]*)\)\s*$/);
    if (!m) break;
    const inner = (m[1] ?? "").trim().toLowerCase();
    if (!VERSION_MARKERS.includes(inner)) break;
    out = out.slice(0, m.index).trim();
  }
  return out;
}

/** 同じ曲の別バージョン (同じアーティスト・同じ元タイトル・別 id)。 */
export function getSongVersions(song: MusicSong): MusicSong[] {
  const base = stripVersionSuffix(song.title);
  return ALL_MUSIC_SONGS.filter(
    (s) =>
      s.artist === song.artist && s.id !== song.id && stripVersionSuffix(s.title) === base,
  );
}

/** 同じアルバムの別バージョン (同じアーティスト・同じ元アルバム名・別 id)。 */
export function getAlbumVersions(album: MusicAlbum): MusicAlbum[] {
  const base = stripVersionSuffix(album.album);
  return getAllMusicAlbums().filter(
    (a) =>
      a.artist === album.artist &&
      a.id !== album.id &&
      stripVersionSuffix(a.album) === base,
  );
}
