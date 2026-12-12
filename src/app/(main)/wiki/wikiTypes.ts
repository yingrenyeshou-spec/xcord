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
