// 最近使った絵文字 / よく使う絵文字を localStorage で管理するユーティリティ。
// Discord 風に「頻度 × 最終使用日時」の重み付けで並べ、上位40件を保持する。
//
// key: "xcord.recentEmojis.v1"
// value: { [emoji: string]: { count: number; lastUsed: number } }
//
// - emoji はユニコード絵文字("🔥")でも、サーバー絵文字トークン(":partyblob:")でも扱える。
// - PC/モバイル共通のフォーマットで保存されるため、同一アカウントで両方から使っても
//   同じ並び順で「最近使用」に出せる(将来のクラウド同期の受け皿にもなる)。

const STORAGE_KEY = "xcord.recentEmojis.v1";
const MAX_RECENT = 40;
const QUICK_ACCESS_COUNT = 6; // 入力欄横に置くワンタップ絵文字の数

export type EmojiUsage = {
  emoji: string;
  count: number;
  lastUsed: number;
};

type Store = Record<string, { count: number; lastUsed: number }>;

// useSyncExternalStore の getSnapshot は「変化していなければ同じ参照を返す」必要がある。
// 以前は getRecentEmojis()/getQuickEmojis() が呼ばれるたびに map().sort().slice() で
// 新しい配列を作って返しており、Reactが「ストアが変化し続けている」と誤判定して
// 無限レンダーループになっていた(Minified React error #185: Maximum update depth exceeded)。
// → localStorageの生文字列が変わっていない限り、計算結果をキャッシュして同じ配列参照を返す。
let cachedRaw: string | null = null;
let cachedStore: Store = {};
let cachedSortedRaw: string | null = null;
let cachedSorted: EmojiUsage[] = [];

function readStore(): Store {
  if (typeof window === "undefined") return cachedStore;
  let raw: string | null;
  try {
    raw = window.localStorage.getItem(STORAGE_KEY);
  } catch {
    return cachedStore;
  }
  if (raw === cachedRaw) return cachedStore;
  cachedRaw = raw;
  try {
    const obj = raw ? JSON.parse(raw) : {};
    cachedStore = typeof obj === "object" && obj ? obj : {};
  } catch {
    cachedStore = {};
  }
  return cachedStore;
}

function writeStore(store: Store) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
    // 別タブ・別コンポーネントに変更を通知
    window.dispatchEvent(new Event("xcord:recent-emojis-changed"));
  } catch {
    /* quota / privateモード等はサイレントに無視 */
  }
}

// 頻度 × 最終使用日時のスコア。最終使用の指数減衰で
// 「昔よく使っていたが最近触っていない」絵文字は自然と下がる。
function score(entry: { count: number; lastUsed: number }): number {
  const now = Date.now();
  const days = Math.max(0, (now - entry.lastUsed) / (1000 * 60 * 60 * 24));
  const decay = Math.exp(-days / 14); // 半減期およそ2週間
  return entry.count * (0.4 + 0.6 * decay);
}

/** 絵文字を1回使ったことを記録する */
export function recordEmojiUse(emoji: string) {
  if (!emoji) return;
  const store = readStore();
  const prev = store[emoji] || { count: 0, lastUsed: 0 };
  const next: Store = { ...store, [emoji]: { count: prev.count + 1, lastUsed: Date.now() } };

  // 保持数を超えたらスコアの低いものから捨てる
  const entries = Object.entries(next);
  if (entries.length > MAX_RECENT) {
    entries.sort(([, a], [, b]) => score(b) - score(a));
    const trimmed: Store = {};
    for (const [k, v] of entries.slice(0, MAX_RECENT)) trimmed[k] = v;
    writeStore(trimmed);
    return;
  }
  writeStore(next);
}

// スコア順に並べた全件(キャッシュ済み・安定参照)。useSyncExternalStore の
// getSnapshot はこちらを使い、件数制限は呼び出し側で useMemo する。
function getSortedRaw(): EmojiUsage[] {
  const store = readStore();
  // readStore() 側のキャッシュキー(cachedRaw)がソート結果作成時から変わっていなければ再利用する
  if (cachedSortedRaw === cachedRaw) return cachedSorted;
  cachedSortedRaw = cachedRaw;
  cachedSorted = Object.entries(store)
    .map(([emoji, v]) => ({ emoji, count: v.count, lastUsed: v.lastUsed }))
    .sort((a, b) => score(b) - score(a));
  return cachedSorted;
}

/** 上位N件の「最近使った絵文字」を返す(スコア順) */
export function getRecentEmojis(limit = MAX_RECENT): EmojiUsage[] {
  return getSortedRaw().slice(0, limit);
}

/** 入力欄横に置くワンタップ絵文字(上位数個) */
export function getQuickEmojis(): EmojiUsage[] {
  return getRecentEmojis(QUICK_ACCESS_COUNT);
}

/** 生のスコア順配列(全件、スライス無し)。useSyncExternalStore の getSnapshot 用。 */
export function getRecentEmojisRaw(): EmojiUsage[] {
  return getSortedRaw();
}

/** 一括削除(設定画面から呼び出す想定) */
export function clearRecentEmojis() {
  writeStore({});
}

/** 変更を購読する(useSyncExternalStore 用) */
export function subscribeRecentEmojis(cb: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const handler = () => cb();
  window.addEventListener("xcord:recent-emojis-changed", handler);
  window.addEventListener("storage", handler);
  return () => {
    window.removeEventListener("xcord:recent-emojis-changed", handler);
    window.removeEventListener("storage", handler);
  };
}