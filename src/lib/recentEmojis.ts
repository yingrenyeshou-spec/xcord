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

function readStore(): Store {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const obj = JSON.parse(raw);
    return typeof obj === "object" && obj ? obj : {};
  } catch {
    return {};
  }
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
  store[emoji] = { count: prev.count + 1, lastUsed: Date.now() };

  // 保持数を超えたらスコアの低いものから捨てる
  const entries = Object.entries(store);
  if (entries.length > MAX_RECENT) {
    entries.sort(([, a], [, b]) => score(b) - score(a));
    const trimmed: Store = {};
    for (const [k, v] of entries.slice(0, MAX_RECENT)) trimmed[k] = v;
    writeStore(trimmed);
    return;
  }
  writeStore(store);
}

/** 上位N件の「最近使った絵文字」を返す(スコア順) */
export function getRecentEmojis(limit = MAX_RECENT): EmojiUsage[] {
  const store = readStore();
  return Object.entries(store)
    .map(([emoji, v]) => ({ emoji, count: v.count, lastUsed: v.lastUsed }))
    .sort((a, b) => score(b) - score(a))
    .slice(0, limit);
}

/** 入力欄横に置くワンタップ絵文字(上位数個) */
export function getQuickEmojis(): EmojiUsage[] {
  return getRecentEmojis(QUICK_ACCESS_COUNT);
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
