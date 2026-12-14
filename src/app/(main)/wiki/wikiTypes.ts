// xcord Wiki の画面で使う型（Team A の API 契約に合わせる）。
export type WikiAuthor = {
  id: string;
  username: string;
  displayName: string;
  avatarUrl?: string | null;
};

export type WikiPageSummary = {
  slug: string;
  title: string;
  summary?: string | null;
  viewCount: number;
  charCount: number;
  updatedAt: string;
  author: WikiAuthor;
  categories?: string[];
};

export type WikiCategory = {
  name: string;
  count: number;
};

export type WikiRecentRevision = {
  id: string;
  slug: string;
  title: string;
  editor: WikiAuthor | string;
  charsAdded: number;
  editSummary?: string | null;
  createdAt: string;
};

export type WikiPageDetail = {
  slug: string;
  title: string;
  content: string;
  summary?: string | null;
  status: string;
  viewCount: number;
  updatedAt: string;
  author: WikiAuthor;
  lastEditor?: WikiAuthor | null;
  isProtected?: boolean;
  canProtect?: boolean;
  categories?: string[];
};

export type WikiRevision = {
  id: string;
  editor: WikiAuthor;
  charsAdded: number;
  editSummary?: string | null;
  createdAt: string;
};

export type WikiRevisionDetail = {
  id: string;
  content: string;
  editSummary?: string | null;
  editor: WikiAuthor;
  createdAt: string;
};

export type WikiRevisionsResponse = {
  revisions: WikiRevision[];
  nextCursor?: string | null;
  totalCount?: number;
};

export const wikiFetcher = async (url: string) => {
  const r = await fetch(url);
  if (!r.ok) {
    const err: any = new Error(`読み込みに失敗しました (${r.status})`);
    err.status = r.status;
    throw err;
  }
  return r.json();
};

/** ランダム記事の slug を取得する。exclude と同じ記事は最大3回まで引き直す。 */
export async function fetchRandomWikiSlug(excludeSlug?: string): Promise<string> {
  let slug = "";
  for (let i = 0; i < 3; i++) {
    const res = await wikiFetcher("/api/wiki/random");
    slug = typeof res?.slug === "string" ? res.slug : "";
    if (!slug) throw new Error("ランダム記事が見つかりませんでした");
    if (slug !== excludeSlug) break;
  }
  return slug;
}

/** 本文中の [[カテゴリ:X]] を出現順・重複なしで抽出する。 */
export function extractWikiCategories(content: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const m of content.matchAll(/\[\[カテゴリ:([^\]]+)\]\]/g)) {
    const name = m[1].trim();
    if (name && !seen.has(name)) {
      seen.add(name);
      out.push(name);
    }
  }
  return out;
}

export function formatWikiDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString("ja-JP", { timeZone: "Asia/Tokyo" });
}

export function formatWikiDateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("ja-JP", { timeZone: "Asia/Tokyo" });
}
