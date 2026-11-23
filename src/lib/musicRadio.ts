// /music のラジオ機能。シード曲／アーティストからラジオ用キューを作る。
// 実際の再生は既存の playSongs / playIllitQueue に任せ、エンジン
// (illitBgm.ts) は触らない。キュー終了後の無限継続も既存の自動再生
// (キュー終了後に buildAutoplayQueue が継ぎ足される仕組み) に任せる。
import {
  ALL_MUSIC_SONGS,
  getMusicArtist,
  getMusicSong,
  getMusicSongsByArtist,
  isMusicSongPlayable,
  type MusicArtistId,
  type MusicSong,
} from "./musicLibrary";
import { buildAutoplayQueue, loadPlayHistory } from "./musicDiscovery";

/** ラジオの保存先 (localStorage)。 */
export const RADIO_STORAGE_KEY = "xcord:music:radio";
/** ラジオキューの目標曲数。 */
export const RADIO_TARGET_COUNT = 50;

export type RadioKind = "song" | "artist";

/** 現在のラジオステーション (保存される形)。 */
export interface RadioStation {
  /** 曲起点のときのシード曲 id。アーティスト起点のときは null。 */
  seedSongId: string | null;
  /** シード曲のアーティスト (曲起点のときも入る。表示用)。 */
  seedArtistId: MusicArtistId | null;
  kind: RadioKind;
  /** ラジオ開始時刻 (ms)。 */
  startedAt: number;
}

function readStation(): RadioStation | null {
  try {
    if (typeof window === "undefined" || typeof localStorage === "undefined") return null;
    const raw = localStorage.getItem(RADIO_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<RadioStation>;
    if (!parsed || typeof parsed !== "object") return null;
    if (parsed.kind === "song") {
      if (!parsed.seedSongId || !getMusicSong(parsed.seedSongId)) return null;
      return {
        seedSongId: parsed.seedSongId,
        seedArtistId: typeof parsed.seedArtistId === "string" ? parsed.seedArtistId as MusicArtistId : null,
        kind: "song",
        startedAt: typeof parsed.startedAt === "number" ? parsed.startedAt : 0,
      };
    }
    if (parsed.kind === "artist") {
      if (!parsed.seedArtistId) return null;
      return {
        seedSongId: null,
        seedArtistId: parsed.seedArtistId as MusicArtistId,
        kind: "artist",
        startedAt: typeof parsed.startedAt === "number" ? parsed.startedAt : 0,
      };
    }
    return null;
  } catch {
    return null;
  }
}

function writeStation(station: RadioStation): void {
  try {
    if (typeof window === "undefined" || typeof localStorage === "undefined") return;
    localStorage.setItem(RADIO_STORAGE_KEY, JSON.stringify(station));
  } catch {
    /* 保存できなくてもラジオ再生は続ける */
  }
}

/** シード曲からラジオ用キューを作る。先頭はシード曲自身で、
// 同アーティスト優先 → 人気曲 → 未聴取の曲の順に、再生できる曲だけで
// 50 曲程度まで集める (重複なし)。 */
export function buildRadioQueue(seedSongId: string, targetCount = RADIO_TARGET_COUNT): string[] {
  const seed = getMusicSong(seedSongId);
  const out: string[] = [];
  const used = new Set<string>();
  const push = (id: string) => {
    if (out.length >= targetCount || used.has(id)) return;
    const s = getMusicSong(id);
    if (!s || !isMusicSongPlayable(s)) return;
    used.add(id);
    out.push(id);
  };
  // (0) シード曲自身を先頭に (playSongs(queue, seedId) でここから始まる)。
  if (seed) push(seed.id);
  if (seed) {
    // (1) シード曲からの自動再生キュー (同アーティスト→人気曲→ライブラリ順)。
    for (const id of buildAutoplayQueue(seed.id, targetCount)) push(id);
    // (2) 同アーティストの他の曲を種にして、まだ足りなければ広げる。
    for (const s of getMusicSongsByArtist(seed.artist)) {
      if (out.length >= targetCount) break;
      for (const id of buildAutoplayQueue(s.id, targetCount)) push(id);
    }
  }
  // (3) まだ足りなければ未聴取の再生できる曲 (ライブラリ順)。
  if (out.length < targetCount) {
    const history = loadPlayHistory();
    for (const s of ALL_MUSIC_SONGS) {
      if (out.length >= targetCount) break;
      if (history[s.id]) continue;
      push(s.id);
    }
  }
  // (4) 最後に、残りの再生できる曲をライブラリ順で埋める。
  if (out.length < targetCount) {
    for (const s of ALL_MUSIC_SONGS) push(s.id);
  }
  return out;
}

/** アーティストからラジオ用キューを作る。そのアーティストの曲を先頭に
 * 並べ、足りない分を buildAutoplayQueue で補う (再生できる曲だけ・重複なし)。 */
export function buildArtistRadioQueue(artistId: MusicArtistId, targetCount = RADIO_TARGET_COUNT): string[] {
  const out: string[] = [];
  const used = new Set<string>();
  const push = (id: string) => {
    if (out.length >= targetCount || used.has(id)) return;
    const s = getMusicSong(id);
    if (!s || !isMusicSongPlayable(s)) return;
    used.add(id);
    out.push(id);
  };
  const artistSongs = getMusicSongsByArtist(artistId);
  // (1) そのアーティストの曲を先頭に並べる。
  for (const s of artistSongs) push(s.id);
  // (2) 足りない分は各曲を種にした自動再生キューで補う。
  for (const s of artistSongs) {
    if (out.length >= targetCount) break;
    for (const id of buildAutoplayQueue(s.id, targetCount)) push(id);
  }
  // (3) まだ足りなければ未聴取の再生できる曲 (ライブラリ順)。
  if (out.length < targetCount) {
    const history = loadPlayHistory();
    for (const s of ALL_MUSIC_SONGS) {
      if (out.length >= targetCount) break;
      if (history[s.id]) continue;
      push(s.id);
    }
  }
  // (4) 最後に、残りの再生できる曲をライブラリ順で埋める。
  if (out.length < targetCount) {
    for (const s of ALL_MUSIC_SONGS) push(s.id);
  }
  return out;
}

// ---- ラジオ状態の保存・読込 ----

/** 現在のステーション (無ければ null)。マウント後に読むこと
 * (SSR とのハイドレーション不一致を防ぐため)。 */
export function loadRadioStation(): RadioStation | null {
  return readStation();
}

/** 曲起点のラジオを開始し、ステーションを保存する。 */
export function startSongRadio(seedSongId: string): RadioStation | null {
  const song = getMusicSong(seedSongId);
  if (!song) return null;
  const station: RadioStation = {
    seedSongId: song.id,
    seedArtistId: song.artist,
    kind: "song",
    startedAt: Date.now(),
  };
  writeStation(station);
  return station;
}

/** アーティスト起点のラジオを開始し、ステーションを保存する。 */
export function startArtistRadio(artistId: MusicArtistId): RadioStation {
  const station: RadioStation = {
    seedSongId: null,
    seedArtistId: artistId,
    kind: "artist",
    startedAt: Date.now(),
  };
  writeStation(station);
  return station;
}

/** ラジオを停止する (ステーション表示を消すだけ。再生中のキューは止めない)。 */
export function stopRadio(): void {
  try {
    if (typeof window === "undefined" || typeof localStorage === "undefined") return;
    localStorage.removeItem(RADIO_STORAGE_KEY);
  } catch {
    /* 消せなくても表示だけの問題 */
  }
}

/** ステーションの表示名 (シード曲名／アーティスト名)。 */
export function getRadioStationTitle(station: RadioStation): string {
  if (station.kind === "song" && station.seedSongId) {
    const song = getMusicSong(station.seedSongId);
    if (song) return song.title;
  }
  if (station.seedArtistId) return getMusicArtist(station.seedArtistId).name;
  return "";
}

/** ステーションの補足表示 (曲起点ならアーティスト名、アーティスト起点なら曲数)。 */
export function getRadioStationSubtitle(station: RadioStation): string {
  if (station.kind === "song" && station.seedArtistId) {
    return getMusicArtist(station.seedArtistId).name;
  }
  if (station.seedArtistId) {
    const count = getMusicSongsByArtist(station.seedArtistId).length;
    return `${count} 曲のアーティストラジオ`;
  }
  return "";
}

/** ラジオキュー (id 一覧) を曲オブジェクトの一覧に変える
 * (page.tsx の playSongs に渡すため。再生できない曲は外す)。 */
export function radioQueueToSongs(queue: string[]): MusicSong[] {
  return queue
    .map((id) => getMusicSong(id))
    .filter((s): s is MusicSong => !!s && isMusicSongPlayable(s));
}
