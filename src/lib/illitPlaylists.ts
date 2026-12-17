// ILLIT BGM プレイリスト (localStorage に保存。サーバーには送らない)。
// 純粋関数 (load/save 以外は localStorage に触らない) なので
// Node プローブでもテストできる。

import type { IllitSongId } from "./illitBgm";

export const ILLIT_PLAYLISTS_KEY = "xcord:illit-playlists";

export interface IllitPlaylist {
  id: string;
  name: string;
  songIds: IllitSongId[];
  createdAt: number;
  updatedAt: number;
}

export function newIllitPlaylistId(): string {
  return (
    Date.now().toString(36) + Math.random().toString(36).slice(2, 8)
  );
}

export function loadIllitPlaylists(): IllitPlaylist[] {
  try {
    if (typeof window === "undefined" || typeof localStorage === "undefined") return [];
    const raw = localStorage.getItem(ILLIT_PLAYLISTS_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (p): p is IllitPlaylist =>
          !!p &&
          typeof p === "object" &&
          typeof (p as IllitPlaylist).id === "string" &&
          typeof (p as IllitPlaylist).name === "string" &&
          Array.isArray((p as IllitPlaylist).songIds),
      )
      .map((p) => ({
        id: p.id,
        name: p.name,
        songIds: p.songIds.filter((s): s is IllitSongId => typeof s === "string"),
        createdAt: typeof p.createdAt === "number" ? p.createdAt : 0,
        updatedAt: typeof p.updatedAt === "number" ? p.updatedAt : 0,
      }));
  } catch {
    return [];
  }
}

export function saveIllitPlaylists(list: IllitPlaylist[]): void {
  try {
    if (typeof window === "undefined" || typeof localStorage === "undefined") return;
    localStorage.setItem(ILLIT_PLAYLISTS_KEY, JSON.stringify(list));
  } catch {
    /* 保存できなくても動く */
  }
}

export function createIllitPlaylist(name: string, songIds: IllitSongId[] = []): IllitPlaylist {
  const trimmed = name.trim();
  const now = Date.now();
  return {
    id: newIllitPlaylistId(),
    name: trimmed.length > 0 ? trimmed : "新しいプレイリスト",
    songIds: [...songIds],
    createdAt: now,
    updatedAt: now,
  };
}

export function renameIllitPlaylist(
  list: IllitPlaylist[],
  id: string,
  name: string,
): IllitPlaylist[] {
  const trimmed = name.trim();
  if (trimmed.length === 0) return list;
  return list.map((p) =>
    p.id === id ? { ...p, name: trimmed, updatedAt: Date.now() } : p,
  );
}

export function deleteIllitPlaylist(list: IllitPlaylist[], id: string): IllitPlaylist[] {
  return list.filter((p) => p.id !== id);
}

export function addSongToIllitPlaylist(
  list: IllitPlaylist[],
  playlistId: string,
  songId: IllitSongId,
): IllitPlaylist[] {
  return addSongToIllitPlaylistResult(list, playlistId, songId).list;
}

/** 追加結果つきの addSongToIllitPlaylist (UI のフィードバック用)。
 * added: 実際に追加された。duplicate: 既に入っていたので追加しなかった。
 * プレイリストが見つからない場合はどちらも false。 */
export interface AddSongToIllitPlaylistResult {
  list: IllitPlaylist[];
  added: boolean;
  duplicate: boolean;
}

export function addSongToIllitPlaylistResult(
  list: IllitPlaylist[],
  playlistId: string,
  songId: IllitSongId,
): AddSongToIllitPlaylistResult {
  const target = list.find((p) => p.id === playlistId);
  if (!target) return { list, added: false, duplicate: false };
  if (target.songIds.includes(songId)) {
    return { list, added: false, duplicate: true };
  }
  return {
    list: list.map((p) =>
      p.id === playlistId
        ? { ...p, songIds: [...p.songIds, songId], updatedAt: Date.now() }
        : p,
    ),
    added: true,
    duplicate: false,
  };
}

/** 曲 id 列から重複を除く (最初の出現順を保つ)。 */
export function dedupeIllitSongIds(songIds: readonly IllitSongId[]): IllitSongId[] {
  return [...new Set(songIds)];
}

/** キュー保存時の自動プレイリスト名 (例: 「キュー 12/17 07:13」)。
 * existingNames と重なる場合は「(2)」「(3)」…を付ける。 */
export function defaultQueuePlaylistName(
  existingNames: readonly string[] = [],
  now: Date = new Date(),
): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  const base = `キュー ${now.getMonth() + 1}/${now.getDate()} ${pad(now.getHours())}:${pad(now.getMinutes())}`;
  if (!existingNames.includes(base)) return base;
  for (let n = 2; ; n += 1) {
    const candidate = `${base} (${n})`;
    if (!existingNames.includes(candidate)) return candidate;
  }
}

/** 再生キューからプレイリストを作る。重複曲は除き、名前が空なら
 * defaultQueuePlaylistName で自動生成する (existingNames との重複回避つき)。 */
export function createIllitPlaylistFromQueue(
  queueSongIds: readonly IllitSongId[],
  name = "",
  existingNames: readonly string[] = [],
): IllitPlaylist {
  const trimmed = name.trim();
  return createIllitPlaylist(
    trimmed.length > 0 ? trimmed : defaultQueuePlaylistName(existingNames),
    dedupeIllitSongIds(queueSongIds),
  );
}

export function removeSongFromIllitPlaylist(
  list: IllitPlaylist[],
  playlistId: string,
  songId: IllitSongId,
): IllitPlaylist[] {
  return list.map((p) =>
    p.id === playlistId
      ? { ...p, songIds: p.songIds.filter((s) => s !== songId), updatedAt: Date.now() }
      : p,
  );
}

/** 曲を from 位置から to 位置へ移動する (範囲外は no-op)。 */
export function moveSongInIllitPlaylist(
  list: IllitPlaylist[],
  playlistId: string,
  from: number,
  to: number,
): IllitPlaylist[] {
  return list.map((p) => {
    if (p.id !== playlistId) return p;
    if (from < 0 || from >= p.songIds.length || to < 0 || to >= p.songIds.length) return p;
    if (from === to) return p;
    const next = [...p.songIds];
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved);
    return { ...p, songIds: next, updatedAt: Date.now() };
  });
}
