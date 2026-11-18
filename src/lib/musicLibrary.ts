// ミュージック (多アーティスト) の曲ライブラリ。
// ILLIT + aespa + H2H + IVE + NewJeans の全曲を 1 つの一覧にする。
// ILLIT のデータは illitBgm.ts (ILLIT_SONGS・BPM・関数名はそのまま)、
// 他アーティストは各ファイル (aespaBgm.ts / h2hBgm.ts / iveBgm.ts /
// newjeansBgm.ts)。曲の形は IllitSong をそのまま使う (ILLIT 以外は
// シンセデータが空で、原曲音源 (audioFile) がある曲だけ再生できる)。
// 曲 id はアーティストごとに接頭辞付き (例: "aespa-supernova") で、
// ILLIT の従来の id ("magnetic" 等) と衝突しない。
// プレイヤー本体は illitBgm.ts のまま (ALL_BGM_SONGS で全曲を探す)。

import { ILLIT_SONGS, ALL_BGM_SONGS, type IllitSong } from "./illitBgm";
import { AESPA_SONGS } from "./aespaBgm";
import { H2H_SONGS } from "./h2hBgm";
import { IVE_SONGS } from "./iveBgm";
import { NEWJEANS_SONGS } from "./newjeansBgm";

export type MusicArtistId = "illit" | "aespa" | "h2h" | "ive" | "newjeans";

export interface MusicArtist {
  id: MusicArtistId;
  /** 表示名。 */
  name: string;
  /** ジャケット・タブ用の代表色。 */
  color: string;
  /** ジャケット用のグラデーション (CSS background)。 */
  gradient: string;
  /** 一覧ヘッダー用の説明。 */
  blurb: string;
}

export const MUSIC_ARTISTS: MusicArtist[] = [
  {
    id: "illit",
    name: "ILLIT",
    color: "#ec4899",
    gradient: "linear-gradient(135deg, #ec4899, #8b5cf6)",
    blurb: "Magnetic は原曲音源、その他の曲はシンセ再現でも聴けます。",
  },
  {
    id: "aespa",
    name: "aespa",
    color: "#8b5cf6",
    gradient: "linear-gradient(135deg, #8b5cf6, #1e1b4b)",
    blurb: "原曲音源で聴けます。音源がまだの曲は「ダウンロード待ち」です。",
  },
  {
    id: "h2h",
    name: "H2H",
    color: "#06b6d4",
    gradient: "linear-gradient(135deg, #06b6d4, #0e7490)",
    blurb: "Hearts2Hearts。原曲音源で聴けます。音源がまだの曲は「ダウンロード待ち」です。",
  },
  {
    id: "ive",
    name: "IVE",
    color: "#ef4444",
    gradient: "linear-gradient(135deg, #ef4444, #7f1d1d)",
    blurb: "原曲音源で聴けます。音源がまだの曲は「ダウンロード待ち」です。",
  },
  {
    id: "newjeans",
    name: "NewJeans",
    color: "#3b82f6",
    gradient: "linear-gradient(135deg, #3b82f6, #1e3a8a)",
    blurb: "原曲音源で聴けます。音源がまだの曲は「ダウンロード待ち」です。",
  },
];

export function getMusicArtist(id: MusicArtistId): MusicArtist {
  return MUSIC_ARTISTS.find((a) => a.id === id) ?? MUSIC_ARTISTS[0];
}

/** アーティスト付きの曲。 */
export type MusicSong = IllitSong & { artist: MusicArtistId };

function withArtist(songs: IllitSong[], artist: MusicArtistId): MusicSong[] {
  return songs.map((s) => ({ ...s, artist }));
}

/** 全アーティストの全曲 (ILLIT 38 + aespa 15 + H2H 8 + IVE 10 + NewJeans 10)。 */
export const ALL_MUSIC_SONGS: MusicSong[] = [
  ...withArtist(ILLIT_SONGS, "illit"),
  ...withArtist(AESPA_SONGS, "aespa"),
  ...withArtist(H2H_SONGS, "h2h"),
  ...withArtist(IVE_SONGS, "ive"),
  ...withArtist(NEWJEANS_SONGS, "newjeans"),
];

/** プレイヤー用の全曲一覧 (illitBgm.ts の ALL_BGM_SONGS と同じもの)。 */
export const ALL_BGM_MUSIC_SONGS: IllitSong[] = ALL_BGM_SONGS;

export function getMusicSong(id: string | null | undefined): MusicSong | undefined {
  if (!id) return undefined;
  return ALL_MUSIC_SONGS.find((s) => s.id === id);
}

export function getMusicSongsByArtist(artistId: MusicArtistId): MusicSong[] {
  return ALL_MUSIC_SONGS.filter((s) => s.artist === artistId);
}

/** 今すぐ再生できる曲かどうか。ILLIT はシンセ再現があるため常に可、
// 他アーティストは原曲音源 (audioFile) がある曲だけ可。 */
export function isMusicSongPlayable(song: IllitSong): boolean {
  return !!song.audioFile || song.melody.length > 0;
}

/** 今すぐ再生できる曲だけの一覧。 */
export function playableMusicSongs(): MusicSong[] {
  return ALL_MUSIC_SONGS.filter(isMusicSongPlayable);
}

/** 原曲音源がある曲の数 (ダウンロード済み)。 */
export function countMusicAudioSongs(): number {
  return ALL_MUSIC_SONGS.filter((s) => !!s.audioFile).length;
}

/** 原曲音源がまだ無い曲 (ダウンロード待ち) の一覧。 */
export function pendingMusicSongs(): MusicSong[] {
  return ALL_MUSIC_SONGS.filter((s) => !s.audioFile && s.melody.length === 0);
}
