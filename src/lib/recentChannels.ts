// 「最近アクセスしたチャンネル」を localStorage で管理するユーティリティ。
// Discord のチャンネル一覧上部に出る "最近訪れたチャンネル" セクション相当。
//
// key: "xcord.recentChannels.v1"
// value: RecentChannel[]  (最新順、最大20件、サーバー横断)
//
// - サーバーごとにフィルタして「このサーバーで最近見たチャンネル」を出せる
// - モバイル/PCで同じ並びを共有する

const STORAGE_KEY = "xcord.recentChannels.v1";
const MAX_RECENT = 20;

export type RecentChannel = {
  serverId: string;
  channelId: string;
  channelName: string;
  channelType: string; // "text" | "voice" | "announcement" | "stage" 等
  // 2026-11-22 日次 #4: 非公開チャンネルに鍵アイコンを出すための記録。
  // 旧レコードには無いため任意（無い場合は RecentChannels 側で一覧から引く）。
  isPrivate?: boolean;
  serverName?: string;
  serverIconUrl?: string | null;
  visitedAt: number;
};

// useSyncExternalStore の getSnapshot は「変化していなければ同じ参照を返す」必要がある。
// 以前は read()/getRecentChannels() 系が毎回 new array (slice/filter) を返しており、
// React が「ストアが変化し続けている」と誤判定して無限レンダーループになっていた
// (Minified React error #185: Maximum update depth exceeded の原因)。
// → localStorage の生文字列が変わっていない限り、同じ配列参照をキャッシュして返す。
let cachedRaw: string | null = null;
let cachedList: RecentChannel[] = [];

function read(): RecentChannel[] {
  if (typeof window === "undefined") return cachedList;
  let raw: string | null;
  try {
    raw = window.localStorage.getItem(STORAGE_KEY);
  } catch {
    return cachedList;
  }
  if (raw === cachedRaw) return cachedList;
  cachedRaw = raw;
  try {
    const arr = raw ? JSON.parse(raw) : [];
    cachedList = Array.isArray(arr) ? arr : [];
  } catch {
    cachedList = [];
  }
  return cachedList;
}

function write(list: RecentChannel[]) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
    window.dispatchEvent(new Event("xcord:recent-channels-changed"));
  } catch {
    /* noop */
  }
}

/** チャンネル訪問を記録する。同じチャンネルは先頭に昇格する */
export function recordChannelVisit(entry: Omit<RecentChannel, "visitedAt">) {
  if (!entry.serverId || !entry.channelId) return;
  // ボイスチャンネルは訪問扱いにしない(Discord もテキスト履歴のみ表示)
  if (entry.channelType === "voice" || entry.channelType === "stage") return;

  const list = read().filter(
    (r) => !(r.serverId === entry.serverId && r.channelId === entry.channelId)
  );
  list.unshift({ ...entry, visitedAt: Date.now() });
  write(list.slice(0, MAX_RECENT));
}

/** すべての最近訪問チャンネル(新しい順) */
export function getRecentChannels(limit = MAX_RECENT): RecentChannel[] {
  return read().slice(0, limit);
}

/** 特定サーバー内の最近訪問チャンネル */
export function getRecentChannelsForServer(
  serverId: string,
  limit = 5
): RecentChannel[] {
  return read()
    .filter((r) => r.serverId === serverId)
    .slice(0, limit);
}

/** 生の履歴配列(全サーバー横断、フィルタ・スライス無し)。
 *  read() のキャッシュをそのまま返すため、中身が変わらない限り同じ配列参照になる。
 *  useSyncExternalStore の getSnapshot はこちらを使うこと(filter/sliceは呼び出し側でuseMemoする)。 */
export function getRecentChannelsRaw(): RecentChannel[] {
  return read();
}

/** 削除されたチャンネルを履歴から取り除く */
export function pruneRecentChannels(existingChannelIds: string[]) {
  const set = new Set(existingChannelIds);
  const list = read().filter((r) => set.has(r.channelId));
  write(list);
}

/** 履歴を全消去 */
export function clearRecentChannels() {
  write([]);
}

export function subscribeRecentChannels(cb: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const handler = () => cb();
  window.addEventListener("xcord:recent-channels-changed", handler);
  window.addEventListener("storage", handler);
  return () => {
    window.removeEventListener("xcord:recent-channels-changed", handler);
    window.removeEventListener("storage", handler);
  };
}