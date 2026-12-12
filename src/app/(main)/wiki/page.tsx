// Wiki 一覧。GET /api/wiki?q=&sort=&limit=&cursor= を読む。
"use client";
import { useState } from "react";
import Link from "next/link";
import useSWR from "swr";
import { BookOpen, Eye, Plus, Search, Trophy } from "lucide-react";
import { useMe } from "@/hooks/useSharedData";
import WikiAiDraftButton from "@/components/WikiAiDraftButton";
import { formatWikiDate, wikiFetcher, type WikiPageSummary } from "./wikiTypes";

type SortKey = "updated" | "views" | "chars";

const SORT_LABEL: Record<SortKey, string> = {
  updated: "更新順",
  views: "閲覧数順",
  chars: "文字数順",
};

const PAGE_LIMIT = 20;

function buildUrl(q: string, sort: SortKey, cursor?: string): string {
  const params = new URLSearchParams({ sort, limit: String(PAGE_LIMIT) });
  if (q) params.set("q", q);
  if (cursor) params.set("cursor", cursor);
  return `/api/wiki?${params.toString()}`;
}

export default function WikiListPage() {
  const { data: me } = useMe();
  const [qInput, setQInput] = useState("");
  const [q, setQ] = useState("");
  const [sort, setSort] = useState<SortKey>("updated");
  const [extraPages, setExtraPages] = useState<WikiPageSummary[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadMoreError, setLoadMoreError] = useState(false);

  const { data, error, mutate } = useSWR(
    buildUrl(q, sort),
    async (url: string) => {
      const res = await wikiFetcher(url);
      setExtraPages([]);
      setNextCursor(res?.nextCursor ?? null);
      setLoadMoreError(false);
      return res;
    },
  );

  const pages: WikiPageSummary[] = [
    ...(Array.isArray((data as any)?.pages) ? (data as any).pages : []),
    ...extraPages,
  ];

  async function loadMore() {
    if (!nextCursor || loadingMore) return;
    setLoadingMore(true);
    setLoadMoreError(false);
    try {
      const res = await wikiFetcher(buildUrl(q, sort, nextCursor));
      const more: WikiPageSummary[] = Array.isArray(res?.pages) ? res.pages : [];
      setExtraPages((prev) => [...prev, ...more]);
      setNextCursor(res?.nextCursor ?? null);
    } catch {
      setLoadMoreError(true);
    } finally {
      setLoadingMore(false);
    }
  }

  return (
    <div className="mx-auto max-w-2xl px-4 py-4">
      <div className="flex items-center gap-2">
        <BookOpen size={20} />
        <h1 className="text-xl font-bold">Wiki</h1>
        <span className="flex-1" />
        <Link
          href="/wiki/editors"
          className="inline-flex items-center gap-1 rounded-full border border-app px-3 py-2.5 text-sm font-bold hover:bg-tertiary"
        >
          <Trophy size={14} />
          編集者ランキング
        </Link>
        {me && (
          <Link
            href="/wiki/new"
            className="btn-accent inline-flex items-center gap-1 rounded-full text-sm font-bold px-3 py-2.5"
          >
            <Plus size={15} />
            新規作成
          </Link>
        )}
      </div>

      {/* AI下書き (Team C 製。親が統合時にマウント)。 */}
      {me && <WikiAiDraftButton />}

      <form
        className="mt-4 flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          setQ(qInput.trim());
        }}
      >
        <div className="flex flex-1 items-center gap-2 rounded-full border border-app bg-secondary px-3">
          <Search size={16} className="shrink-0 text-muted" />
          <input
            value={qInput}
            onChange={(e) => setQInput(e.target.value)}
            placeholder="記事を検索"
            className="w-full bg-transparent py-2.5 text-sm outline-none"
          />
        </div>
        <select
          value={sort}
          onChange={(e) => setSort(e.target.value as SortKey)}
          className="rounded-full border border-app bg-secondary px-3 py-2.5 text-sm outline-none"
          aria-label="並び替え"
        >
          {(Object.keys(SORT_LABEL) as SortKey[]).map((k) => (
            <option key={k} value={k}>
              {SORT_LABEL[k]}
            </option>
          ))}
        </select>
      </form>

      {data && !error && (
        <p className="mt-3 text-xs text-muted">{pages.length}件表示中</p>
      )}

      {error ? (
        <div className="mt-4">
          <p className="text-sm text-error">読み込みに失敗しました</p>
          <button
            type="button"
            onClick={() => void mutate()}
            className="mt-2 rounded-full border border-app px-4 py-2.5 text-sm font-bold hover:bg-tertiary"
          >
            もう一度試す
          </button>
        </div>
      ) : !data ? (
        <p className="mt-4 text-sm text-muted">読み込み中…</p>
      ) : pages.length === 0 ? (
        <p className="mt-4 text-sm text-muted">
          {q ? "記事が見つかりませんでした" : "記事がまだありません"}
        </p>
      ) : (
        <>
          <ul className="mt-4 space-y-2">
            {pages.map((p) => (
              <li key={p.slug}>
                <Link
                  href={`/wiki/${encodeURIComponent(p.slug)}`}
                  className="block rounded-xl border border-app bg-secondary px-4 py-3 hover:bg-tertiary transition-colors"
                >
                  <span className="block text-sm font-semibold">{p.title}</span>
                  {p.summary && (
                    <span className="mt-0.5 block text-xs text-muted line-clamp-2">{p.summary}</span>
                  )}
                  <span className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted">
                    <span className="inline-flex items-center gap-1">
                      <Eye size={13} />
                      {p.viewCount.toLocaleString("ja-JP")}
                    </span>
                    <span>{p.charCount.toLocaleString("ja-JP")}文字</span>
                    <span>{formatWikiDate(p.updatedAt)}</span>
                    <span>{p.author?.displayName ?? ""}</span>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
          {loadMoreError && (
            <p className="mt-4 text-sm text-error">読み込みに失敗しました。もう一度お試しください</p>
          )}
          {nextCursor && (
            <button
              type="button"
              onClick={loadMore}
              disabled={loadingMore}
              className="mt-4 w-full rounded-full border border-app py-2.5 text-sm font-bold hover:bg-tertiary disabled:opacity-50"
            >
              {loadingMore ? "読み込み中…" : "もっと見る"}
            </button>
          )}
        </>
      )}
    </div>
  );
}
