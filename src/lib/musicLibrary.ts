// ミュージック (多アーティスト) の曲ライブラリ。
// ILLIT + aespa + H2H + IVE + NewJeans + 新規 23 アーティストの全曲を
// 1 つの一覧にする。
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
import { ICHIJO_YUU_SONGS } from "./ichijoYuuBgm";
import { VAUNDY_SONGS } from "./vaundyBgm";
import { AYUMU_IMAZU_SONGS } from "./ayumuImazuBgm";
import { MRS_GREEN_APPLE_SONGS } from "./mrsGreenAppleBgm";
import { MILK_SONGS } from "./milkBgm";
import { BEFIRST_SONGS } from "./befirstBgm";
import { XG_SONGS } from "./xgBgm";
import { AE_GROUP_SONGS } from "./aeGroupBgm";
import { HANA_SONGS } from "./hanaBgm";
import { GENIN_SONGS } from "./geninBgm";
import { TWS_SONGS } from "./twsBgm";
import { ISSUE_SONGS } from "./issueBgm";
import { TWICE_SONGS } from "./twiceBgm";
import { ATEEZ_SONGS } from "./ateezBgm";
import { A2O_SONGS } from "./a2oBgm";
import { NEWS_SONGS } from "./newsBgm";
import { YENA_SONGS } from "./yenaBgm";
import { YOASOBI_SONGS } from "./yoasobiBgm";
import { RIIZE_SONGS } from "./riizeBgm";
import { LESSERA_SONGS } from "./lesseraBgm";
import { INMUKING_SONGS } from "./inmukingBgm";
import { HIGEDAN_SONGS } from "./higedanBgm";
import { KINGNU_SONGS } from "./kingnuBgm";
import { KIIIKIII_SONGS } from "./kiiikiiiBgm";

export type MusicArtistId =
  | "illit"
  | "aespa"
  | "h2h"
  | "ive"
  | "newjeans"
  | "ichijo-yuu"
  | "vaundy"
  | "ayumu-imazu"
  | "mrs-green-apple"
  | "milk"
  | "befirst"
  | "xg"
  | "ae-group"
  | "hana"
  | "genin"
  | "tws"
  | "issue"
  | "twice"
  | "ateez"
  | "a2o"
  | "news"
  | "yoasobi"
  | "riize"
  | "lessera"
  | "inmuking"
  | "yena"
  | "higedan"
  | "kingnu"
  | "kiiikiii";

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
    blurb: "原曲音源 36 曲。音源がない 2 曲はシンセ再現で聴けます。",
  },
  {
    id: "aespa",
    name: "aespa",
    color: "#8b5cf6",
    gradient: "linear-gradient(135deg, #8b5cf6, #1e1b4b)",
    blurb: "全 15 曲、原曲音源で聴けます。",
  },
  {
    id: "h2h",
    name: "H2H",
    color: "#06b6d4",
    gradient: "linear-gradient(135deg, #06b6d4, #0e7490)",
    blurb: "Hearts2Hearts。全 16 曲、原曲音源で聴けます。日本語版 3 曲＋「Candy Box Lover」も。",
  },
  {
    id: "ive",
    name: "IVE",
    color: "#ef4444",
    gradient: "linear-gradient(135deg, #ef4444, #7f1d1d)",
    blurb: "全 20 曲、原曲音源で聴けます。「Looks Can Kill」EP 全 6 曲＋「BANG BANG」も。",
  },
  {
    id: "newjeans",
    name: "NewJeans",
    color: "#3b82f6",
    gradient: "linear-gradient(135deg, #3b82f6, #1e3a8a)",
    blurb: "全 18 曲、原曲音源で聴けます。",
  },
  {
    id: "ichijo-yuu",
    name: "一条ゆう",
    color: "#fb7185",
    gradient: "linear-gradient(135deg, #fb7185, #be123c)",
    blurb: "TikTok でバズった「多摩川で、恋…したい♡」1 曲、原曲音源で聴けます。",
  },
  {
    id: "vaundy",
    name: "Vaundy",
    color: "#f59e0b",
    gradient: "linear-gradient(135deg, #f59e0b, #92400e)",
    blurb: "「しわあわせ」「踊り子」「不可幸力」など 12 曲、原曲音源で聴けます。",
  },
  {
    id: "ayumu-imazu",
    name: "Ayumu Imazu",
    color: "#10b981",
    gradient: "linear-gradient(135deg, #10b981, #065f46)",
    blurb: "「結び」1 曲、原曲音源で聴けます。",
  },
  {
    id: "mrs-green-apple",
    name: "Mrs. GREEN APPLE",
    color: "#84cc16",
    gradient: "linear-gradient(135deg, #84cc16, #3f6212)",
    blurb: "「シンデレラ」「WanteD! WanteD!」2 曲、原曲音源で聴けます。",
  },
  {
    id: "milk",
    name: "M!LK",
    color: "#facc15",
    gradient: "linear-gradient(135deg, #facc15, #854d0e)",
    blurb: "「ザッツ!超常」1 曲、原曲音源で聴けます。",
  },
  {
    id: "befirst",
    name: "BE:FIRST",
    color: "#0ea5e9",
    gradient: "linear-gradient(135deg, #0ea5e9, #0c4a6e)",
    blurb: "「NOW U KNOW」1 曲、原曲音源で聴けます。",
  },
  {
    id: "xg",
    name: "XG",
    color: "#a855f7",
    gradient: "linear-gradient(135deg, #a855f7, #581c87)",
    blurb: "「DEPENDS」1 曲、原曲音源で聴けます。",
  },
  {
    id: "ae-group",
    name: "Aぇ! group",
    color: "#f97316",
    gradient: "linear-gradient(135deg, #f97316, #7c2d12)",
    blurb: "「Emotion」1 曲、原曲音源で聴けます。",
  },
  {
    id: "hana",
    name: "HANA",
    color: "#e879f9",
    gradient: "linear-gradient(135deg, #e879f9, #701a75)",
    blurb: "「Slidin」1 曲、原曲音源で聴けます。",
  },
  {
    id: "genin",
    name: "原因は自分にある。",
    color: "#14b8a6",
    gradient: "linear-gradient(135deg, #14b8a6, #134e4a)",
    blurb: "Billboard Japan Hot 100 1 位「ラブリーズン」1 曲、原曲音源で聴けます。",
  },
  {
    id: "tws",
    name: "TWS",
    color: "#6366f1",
    gradient: "linear-gradient(135deg, #6366f1, #312e81)",
    blurb: "「Call My Name」1 曲、原曲音源で聴けます。",
  },
  {
    id: "issue",
    name: "IS:SUE",
    color: "#64748b",
    gradient: "linear-gradient(135deg, #64748b, #1e293b)",
    blurb: "「New Look」1 曲、原曲音源で聴けます。",
  },
  {
    id: "twice",
    name: "TWICE",
    color: "#ec4899",
    gradient: "linear-gradient(135deg, #ec4899, #9d174d)",
    blurb: "「What is Love?」「FANCY」など 27 曲、原曲音源で聴けます。",
  },
  {
    id: "ateez",
    name: "ATEEZ",
    color: "#f43f5e",
    gradient: "linear-gradient(135deg, #f43f5e, #7c3aed)",
    blurb: "「BAD」「BOUNCY (K-HOT CHILLI PEPPERS)」「Lemon Drop」3 曲、原曲音源で聴けます。「She So Bad」は「BAD」のサビのフレーズです。",
  },
  {
    id: "a2o",
    name: "A2O",
    color: "#38bdf8",
    gradient: "linear-gradient(135deg, #38bdf8, #f472b6)",
    blurb: "「BOSS」「Under My Skin (A2O)」「B.B.B」「Love Got Me Ooh」「BAD HABITS TONITE」「NEON」「SUPERSTAR」など 15 曲、原曲音源で聴けます。",
  },
  {
    id: "news",
    name: "NEWS",
    color: "#f59e0b",
    gradient: "linear-gradient(135deg, #facc15, #dc2626)",
    blurb: "「チャンカパーナ」「weeeek」2 曲、原曲音源で聴けます。",
  },
  {
    id: "yoasobi",
    name: "YOASOBI",
    color: "#c026d3",
    gradient: "linear-gradient(135deg, #c026d3, #9333ea)",
    blurb: "Ayaseとikuraによる音楽ユニット。「アイドル」はTVアニメOP、Billboard Japan Hot 100で21週連続首位の記録的ヒット。",
  },
  {
    id: "riize",
    name: "RIIZE",
    color: "#15803d",
    gradient: "linear-gradient(135deg, #15803d, #166534)",
    blurb: "SMエンタテインメントのボーイズグループ。「Love 119」はiTunesトップソング9ヶ国で1位のヒット曲。日本語版も2024-01-24に配信。",
  },
  {
    id: "lessera",
    name: "LE SSERAFIM",
    color: "#1e40af",
    gradient: "linear-gradient(135deg, #1e40af, #0f172a)",
    blurb: "「FEARLESS」「ANTIFRAGILE」「Perfect Night」「EASY」「CRAZY」「HOT」22曲、原曲音源で聴けます。",
  },
  {
    id: "inmuking",
    name: "YAJU-MC",
    color: "#eab308",
    gradient: "linear-gradient(135deg, #eab308, #78350f)",
    blurb: "「INMU KING」1曲、原曲音源で聴けます。やじゅまん (YAJU-MC) によるAI生成のミーム曲。野獣先輩の語録を盛り込んだ中毒性のある1曲。REBORN版 (修正版) の音源を使用。",
  },
  {
    id: "yena",
    name: "YENA",
    color: "#f472b6",
    gradient: "linear-gradient(135deg, #f472b6, #fb7185)",
    blurb: "「SMILEY」「SMARTPHONE」「Hate Rodrigo」「NEMONEMO」など 7 曲、原曲音源で聴けます。",
  },
  {
    id: "higedan",
    name: "Official髭男dism",
    color: "#ea580c",
    gradient: "linear-gradient(135deg, #ea580c, #7c2d12)",
    blurb: "「Pretender」「Subtitle」「I LOVE...」「ミックスナッツ」など 16 曲、原曲音源で聴けます。",
  },
  {
    id: "kiiikiii",
    name: "KiiiKiii",
    color: "#22d3ee",
    gradient: "linear-gradient(135deg, #22d3ee, #164e63)",
    blurb: "「404 (New Era)」「I DO ME」「DANCING ALONE」など 12 曲、原曲音源で聴けます。",
  },
  {
    id: "kingnu",
    name: "King Gnu",
    color: "#b91c1c",
    gradient: "linear-gradient(135deg, #b91c1c, #111827)",
    blurb: "「SPECIALZ」「白日」「一途」「逆夢」など 10 曲、原曲音源で聴けます。",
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

/** 全アーティストの全曲 (ILLIT 86 + aespa 15 + H2H 16 + IVE 20 + NewJeans 18 + 新規 12 アーティスト各 1 曲 + TWICE 16 + ATEEZ 3 + A2O 4 + NEWS 2 + 新規 3 アーティスト (YOASOBI 1 + RIIZE 1 + LE SSERAFIM 6) + 既存アーティスト新曲 17 + INMU KING 1 + Catch Catch 1 + TWICE 人気曲 10 + LE SSERAFIM 人気曲 16 + A2O 人気曲 10 + ヒゲダン人気曲 16 + Vaundy 人気曲 10 + King Gnu 人気曲 10 = 299 + support-ticket cmwvjrdik B班 12曲 (TWS 2 + RIIZE 3 + IVE 2 + aespa 3 + LE SSERAFIM 1 + TWICE 1) = 311 + music-standard 2026-11-25 18曲 (Mrs. GREEN APPLE 青と夏・インフェルノ・ライラック + YOASOBI 夜に駆ける・群青・勇者 + NEWS 恋を知らない君へ・EMMA + BE:FIRST Mainstream・Smile Again + XG WOKE UP・LEFT RIGHT + ATEEZ Crazy Form・WORK + RIIZE Talk Saxy・Insomnia + TWS はじめまして + HANA Blue Jeans) = 329)。 */
export const ALL_MUSIC_SONGS: MusicSong[] = [
  ...withArtist(ILLIT_SONGS, "illit"),
  ...withArtist(AESPA_SONGS, "aespa"),
  ...withArtist(H2H_SONGS, "h2h"),
  ...withArtist(IVE_SONGS, "ive"),
  ...withArtist(NEWJEANS_SONGS, "newjeans"),
  ...withArtist(ICHIJO_YUU_SONGS, "ichijo-yuu"),
  ...withArtist(VAUNDY_SONGS, "vaundy"),
  ...withArtist(AYUMU_IMAZU_SONGS, "ayumu-imazu"),
  ...withArtist(MRS_GREEN_APPLE_SONGS, "mrs-green-apple"),
  ...withArtist(MILK_SONGS, "milk"),
  ...withArtist(BEFIRST_SONGS, "befirst"),
  ...withArtist(XG_SONGS, "xg"),
  ...withArtist(AE_GROUP_SONGS, "ae-group"),
  ...withArtist(HANA_SONGS, "hana"),
  ...withArtist(GENIN_SONGS, "genin"),
  ...withArtist(TWS_SONGS, "tws"),
  ...withArtist(ISSUE_SONGS, "issue"),
  ...withArtist(TWICE_SONGS, "twice"),
  ...withArtist(ATEEZ_SONGS, "ateez"),
  ...withArtist(A2O_SONGS, "a2o"),
  ...withArtist(NEWS_SONGS, "news"),
  ...withArtist(YENA_SONGS, "yena"),
  ...withArtist(YOASOBI_SONGS, "yoasobi"),
  ...withArtist(RIIZE_SONGS, "riize"),
  ...withArtist(LESSERA_SONGS, "lessera"),
  ...withArtist(INMUKING_SONGS, "inmuking"),
  ...withArtist(HIGEDAN_SONGS, "higedan"),
  ...withArtist(KINGNU_SONGS, "kingnu"),
  ...withArtist(KIIIKIII_SONGS, "kiiikiii"),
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

// ---- blurb の曲数の動的生成 (P0-5) ----
// 一部の blurb に手書きの曲数が残っていて実態とずれていた
// (ILLIT 36 曲→86 曲等)。曲が増えるたびに手で直す運用は破綻するため、
// 曲数を含む 6 件の blurb をここで実際の曲数から作り直す。
// 説明文の本体は残し、曲数の部分だけを動的にする。
function refreshMusicArtistBlurbs(): void {
  const counts = new Map<MusicArtistId, { total: number; audio: number }>();
  for (const a of MUSIC_ARTISTS) {
    const songs = ALL_MUSIC_SONGS.filter((s) => s.artist === a.id);
    counts.set(a.id, {
      total: songs.length,
      audio: songs.filter((s) => !!s.audioFile).length,
    });
  }
  const set = (id: MusicArtistId, blurb: string) => {
    const entry = MUSIC_ARTISTS.find((a) => a.id === id);
    if (entry) entry.blurb = blurb;
  };
  const illit = counts.get("illit");
  if (illit) {
    set("illit", `原曲音源 ${illit.audio} 曲。音源がない ${illit.total - illit.audio} 曲はシンセ再現で聴けます。`);
  }
  const aespa = counts.get("aespa");
  if (aespa) set("aespa", `全 ${aespa.total} 曲、原曲音源で聴けます。`);
  const h2h = counts.get("h2h");
  if (h2h) {
    set("h2h", `Hearts2Hearts。全 ${h2h.total} 曲、原曲音源で聴けます。日本語版 3 曲＋「Candy Box Lover」も。`);
  }
  const ive = counts.get("ive");
  if (ive) {
    set("ive", `全 ${ive.total} 曲、原曲音源で聴けます。「Looks Can Kill」EP 全 6 曲＋「BANG BANG」も。`);
  }
  const newjeans = counts.get("newjeans");
  if (newjeans) {
    set("newjeans", `全 ${newjeans.total} 曲、原曲音源で聴けます。`);
  }
  const yena = counts.get("yena");
  if (yena) {
    set("yena", `「SMILEY」「SMARTPHONE」「Hate Rodrigo」「NEMONEMO」など ${yena.total} 曲、原曲音源で聴けます。`);
  }
}
refreshMusicArtistBlurbs();

// ---- パーソナライズドミックスの保存 (おすすめ班。localStorage のみ。
// Q5 アカウント同期とは別で、サーバーには送らない) ----

/** ミックスの保存キー。 */
export const MUSIC_MIXES_KEY = "xcord:music:mixes";
/** 保存するミックスの最大数。 */
const MUSIC_MIXES_MAX = 20;

export interface SavedMusicMix {
  /** ミックス名 (「今週の発見」「お気に入りミックス」等)。 */
  name: string;
  /** 曲 id 列 (再生順)。 */
  songIds: string[];
  /** 最終更新時刻 (ms)。 */
  updatedAt: number;
}

function readSavedMusicMixes(): SavedMusicMix[] {
  try {
    if (typeof window === "undefined" || typeof localStorage === "undefined") return [];
    const raw = localStorage.getItem(MUSIC_MIXES_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: SavedMusicMix[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== "object") continue;
      const rec = item as Record<string, unknown>;
      if (typeof rec.name !== "string" || !rec.name.trim()) continue;
      if (!Array.isArray(rec.songIds)) continue;
      const songIds = [...new Set(rec.songIds)].filter(
        (id): id is string => typeof id === "string" && !!getMusicSong(id),
      );
      out.push({
        name: rec.name.trim(),
        songIds,
        updatedAt: typeof rec.updatedAt === "number" ? rec.updatedAt : 0,
      });
    }
    return out;
  } catch {
    return [];
  }
}

function writeSavedMusicMixes(mixes: SavedMusicMix[]): void {
  try {
    if (typeof window === "undefined" || typeof localStorage === "undefined") return;
    localStorage.setItem(MUSIC_MIXES_KEY, JSON.stringify(mixes));
  } catch {
    /* 保存できなくても表示は続ける */
  }
}

/** 保存済みミックスの一覧 (新しいものが先頭)。 */
export function loadMusicMixes(): SavedMusicMix[] {
  return readSavedMusicMixes();
}

/** ミックスを保存する (同名があれば上書き)。保存後の一覧を返す。 */
export function saveMusicMix(name: string, songIds: string[]): SavedMusicMix[] {
  const cleanName = name.trim();
  if (!cleanName) return readSavedMusicMixes();
  const ids = [...new Set(songIds)].filter(
    (id) => typeof id === "string" && !!getMusicSong(id),
  );
  const mixes = readSavedMusicMixes();
  const entry: SavedMusicMix = { name: cleanName, songIds: ids, updatedAt: Date.now() };
  const idx = mixes.findIndex((m) => m.name === cleanName);
  if (idx >= 0) mixes[idx] = entry;
  else mixes.unshift(entry);
  const trimmed = mixes.slice(0, MUSIC_MIXES_MAX);
  writeSavedMusicMixes(trimmed);
  return trimmed;
}

/** ミックスを削除する。削除後の一覧を返す。 */
export function deleteMusicMix(name: string): SavedMusicMix[] {
  const rest = readSavedMusicMixes().filter((m) => m.name !== name);
  writeSavedMusicMixes(rest);
  return rest;
}
