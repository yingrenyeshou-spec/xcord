// Wiki の「ブックマーク」と「最近見た記事」。この端末の localStorage にだけ保存する。

export interface WikiLocalEntry {
  slug: string;
  title: string;
}

export const WIKI_BOOKMARKS_KEY = "xcord:wiki:bookmarks";
export const WIKI_RECENT_KEY = "xcord:wiki:recent-views";
export const WIKI_FONT_KEY = "xcord:wiki:large-font";
export const WIKI_BOOKMARKS_MAX = 100;
export const WIKI_RECENT_MAX = 10;

/** 先頭に追加する (同じ slug は1件にまとめ、上限を超えた分は捨てる)。 */
export function pushWikiEntry(list: readonly WikiLocalEntry[], entry: WikiLocalEntry, max: number): WikiLocalEntry[] {
  return [entry, ...list.filter((e) => e.slug !== entry.slug)].slice(0, max);
}

export function loadWikiList(key: string): WikiLocalEntry[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (e): e is WikiLocalEntry => !!e && typeof e.slug === "string" && typeof e.title === "string",
    );
  } catch {
    return [];
  }
}

export function saveWikiList(key: string, list: WikiLocalEntry[]): void {
  try {
    localStorage.setItem(key, JSON.stringify(list));
  } catch {
    /* 保存できなくても表示は続ける */
  }
}

/** 読了目安 (分)。日本語は 1 分 500 文字で計算する。 */
export function wikiReadMinutes(chars: number): number {
  return Math.max(1, Math.ceil(chars / 500));
}
