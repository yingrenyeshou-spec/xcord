// Wiki 一覧。GET /api/wiki?q=&sort=&category=&limit=&cursor= を読む。
"use client";
import { Suspense, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import useSWR from "swr";
import { BookOpen, Clock, Eye, Plus, Search, Shuffle, Tag, Trophy, X } from "lucide-react";
import { useMe } from "@/hooks/useSharedData";
import WikiAiDraftButton from "@/components/WikiAiDraftButton";
import { WIKI_BOOKMARKS_KEY, WIKI_RECENT_KEY, loadWikiList, type WikiLocalEntry } from "@/lib/wikiLocal";
import {
  fetchRandomWikiSlug,
  formatWikiDate,
  formatWikiDateTime,
  wikiFetcher,
  type WikiCategory,
  type WikiPageSummary,
  type WikiRecentRevision,
} from "./wikiTypes";

type SortKey = "updated" | "views" | "chars";

const SORT_LABEL: Record<SortKey, string> = {
  updated: "更新順",
  views: "閲覧数順",
  chars: "文字数順",
};

const PAGE_LIMIT = 20;

function buildUrl(q: string, sort: SortKey, category: string, cursor?: string): string {
  const params = new URLSearchParams({ sort, limit: String(PAGE_LIMIT) });
  if (q) params.set("q", q);
  if (category) params.set("category", category);
  if (cursor) params.set("cursor", cursor);
  return `/api/wiki?${params.toString()}`;
}

function editorName(editor: WikiRecentRevision["editor"]): string {
  if (!editor) return "";
  return typeof editor === "string" ? editor : (editor.displayName ?? "");
}

function WikiListPageInner() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { data: me } = useMe();
  // 記事ページのWiki内検索から /wiki?q= で来たときの初期値。
  const [qInput, setQInput] = useState(() => searchParams.get("q") ?? "");
  const [q, setQ] = useState(() => searchParams.get("q") ?? "");
  const [sort, setSort] = useState<SortKey>("updated");
  const [category, setCategory] = useState(() => searchParams.get("category") ?? "");
  const [extraPages, setExtraPages] = useState<WikiPageSummary[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadMoreError, setLoadMoreError] = useState(false);
  const [randomLoading, setRandomLoading] = useState(false);
  const [randomError, setRandomError] = useState(false);

  const [compact, setCompact] = useState(false);
  const [bookmarks, setBookmarks] = useState<WikiLocalEntry[]>([]);
  const [viewed, setViewed] = useState<WikiLocalEntry[]>([]);
  const searchRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    setBookmarks(loadWikiList(WIKI_BOOKMARKS_KEY));
    setViewed(loadWikiList(WIKI_RECENT_KEY));
    try {
      setCompact(localStorage.getItem("xcord:wiki:compact") === "1");
    } catch {
      /* 読めなくても既定の表示 */
    }
    // 「/」キーで検索欄へ移動する。
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "/" || e.metaKey || e.ctrlKey || e.altKey) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)) return;
      e.preventDefault();
      searchRef.current?.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  function toggleCompact() {
    setCompact(!compact);
    try {
      localStorage.setItem("xcord:wiki:compact", compact ? "0" : "1");
    } catch {
      /* 保存できなくても切り替えはする */
    }
  }

  // ライブ検索: 入力から300msで反映（Enter不要）。
  useEffect(() => {
    const t = setTimeout(() => setQ(qInput.trim()), 300);
    return () => clearTimeout(t);
  }, [qInput]);

  // 記事ページのカテゴリリンクや戻る操作でURLが変わったら追従する。
  const paramCategory = searchParams.get("category") ?? "";
  useEffect(() => {
    setCategory((prev) => (prev === paramCategory ? prev : paramCategory));
  }, [paramCategory]);

  function selectCategory(name: string) {
    setCategory(name);
    router.replace(name ? `/wiki?category=${encodeURIComponent(name)}` : "/wiki", {
      scroll: false,
    });
  }

  const filtering = qInput.trim() !== "" || category !== "";

  // 現在の検索条件 (loadMore の応答が古い条件のものか判定する)。
  const currentKey = buildUrl(q, sort, category);
  const currentKeyRef = useRef(currentKey);
  currentKeyRef.current = currentKey;

  const { data, error, mutate } = useSWR(
    currentKey,
    async (url: string) => {
      const res = await wikiFetcher(url);
      setExtraPages([]);
      setNextCursor(res?.nextCursor ?? null);
      setLoadMoreError(false);
      return res;
    },
    // タブに戻っただけで再取得すると「もっと見る」で読み込んだ分が消えて
    // 先頭に戻ってしまうため、フォーカス復帰・再接続での自動再取得は切る。
    { revalidateOnFocus: false, revalidateOnReconnect: false },
  );

  const { data: categoriesData } = useSWR("/api/wiki/categories", wikiFetcher);
  const categories: WikiCategory[] = Array.isArray(categoriesData?.categories)
    ? categoriesData.categories
    : [];

  const { data: recentData } = useSWR(filtering ? null : "/api/wiki/recent?limit=8", wikiFetcher);
  const recent: WikiRecentRevision[] = (
    Array.isArray(recentData?.revisions) ? recentData.revisions : []
  ).slice(0, 8);

  const pages: WikiPageSummary[] = [
    ...(Array.isArray((data as any)?.pages) ? (data as any).pages : []),
    ...extraPages,
  ];

  const showRecent = !filtering && recent.length > 0;
  const cardGrid = showRecent
    ? "sm:grid-cols-2 xl:grid-cols-3"
    : "sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4";

  async function loadMore() {
    if (!nextCursor || loadingMore) return;
    setLoadingMore(true);
    setLoadMoreError(false);
    const requestKey = currentKey;
    try {
      const res = await wikiFetcher(buildUrl(q, sort, category, nextCursor));
      // 待っている間に検索条件が変わっていたら、古い条件の続きは捨てる。
      if (currentKeyRef.current !== requestKey) return;
      const more: WikiPageSummary[] = Array.isArray(res?.pages) ? res.pages : [];
      setExtraPages((prev) => [...prev, ...more]);
      setNextCursor(res?.nextCursor ?? null);
    } catch {
      setLoadMoreError(true);
    } finally {
      setLoadingMore(false);
    }
  }

  async function goRandom() {
    if (randomLoading) return;
    setRandomLoading(true);
    setRandomError(false);
    try {
      const slug = await fetchRandomWikiSlug();
      router.push(`/wiki/${encodeURIComponent(slug)}`);
    } catch {
      setRandomError(true);
      setRandomLoading(false);
    }
  }

  return (
    <div className="flex-1 min-h-0 w-full overflow-y-auto"><div className="mx-auto w-full max-w-7xl px-4 py-4 sm:px-6 lg:px-8 lg:py-6">
      <div className="flex flex-wrap items-center gap-2">
        <BookOpen size={20} />
        <h1 className="text-xl font-bold lg:text-2xl">Wiki</h1>
        <span className="flex-1" />
        <button
          type="button"
          onClick={goRandom}
          disabled={randomLoading}
          className="inline-flex items-center gap-1 rounded-full border border-app px-3 py-2.5 text-sm font-bold hover:bg-tertiary disabled:opacity-50"
        >
          <Shuffle size={14} />
          {randomLoading ? "抽選中…" : "ランダム記事"}
        </button>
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
      {randomError && (
        <p className="mt-2 text-sm text-error">ランダム記事を取得できませんでした</p>
      )}

      {/* AI下書き (Team C 製。親が統合時にマウント)。 */}
      {me && <WikiAiDraftButton />}

      <div className="mt-4 flex gap-2">
        <div className="flex flex-1 items-center gap-2 rounded-full border border-app bg-secondary px-3">
          <Search size={16} className="shrink-0 text-muted" />
          <input
            ref={searchRef}
            value={qInput}
            onChange={(e) => setQInput(e.target.value)}
            placeholder="記事を検索 ( / )"
            aria-label="記事を検索"
            className="w-full min-w-0 bg-transparent py-2.5 text-sm outline-none"
          />
          {qInput && (
            <button
              type="button"
              onClick={() => setQInput("")}
              aria-label="検索をクリア"
              className="shrink-0 rounded-full p-1 text-muted hover:bg-tertiary"
            >
              <X size={15} />
            </button>
          )}
        </div>
        <select
          value={sort}
          onChange={(e) => setSort(e.target.value as SortKey)}
          className="shrink-0 rounded-full border border-app bg-secondary px-3 py-2.5 text-sm outline-none"
          aria-label="並び替え"
        >
          {(Object.keys(SORT_LABEL) as SortKey[]).map((k) => (
            <option key={k} value={k}>
              {SORT_LABEL[k]}
            </option>
          ))}
        </select>
        <button
          type="button"
          onClick={toggleCompact}
          aria-pressed={compact}
          className="shrink-0 rounded-full border border-app bg-secondary px-3 py-2.5 text-sm font-bold hover:bg-tertiary"
        >
          {compact ? "カード" : "一覧"}
        </button>
      </div>

      {!filtering &&
        ([
          ["ブックマーク", bookmarks],
          ["最近見た記事", viewed],
        ] as const).map(([label, list]) =>
          list.length > 0 ? (
            <div key={label} className="mt-3 flex items-center gap-1.5 overflow-x-auto pb-1">
              <span className="shrink-0 text-xs font-bold text-muted">{label}</span>
              {list.map((e) => (
                <Link
                  key={e.slug}
                  href={`/wiki/${encodeURIComponent(e.slug)}`}
                  className="max-w-48 shrink-0 truncate rounded-full border border-app px-3 py-1.5 text-xs font-bold hover:bg-tertiary"
                >
                  {e.title}
                </Link>
              ))}
            </div>
          ) : null,
        )}

      {categories.length > 0 && (
        <div className="mt-3 flex flex-wrap gap-1.5">
          <button
            type="button"
            onClick={() => selectCategory("")}
            className={
              category === ""
                ? "btn-accent inline-flex items-center gap-1 rounded-full px-3 py-1.5 text-xs font-bold"
                : "inline-flex items-center gap-1 rounded-full border border-app px-3 py-1.5 text-xs font-bold hover:bg-tertiary"
            }
          >
            すべて
          </button>
          {categories.map((c) => (
            <button
              key={c.name}
              type="button"
              onClick={() => selectCategory(category === c.name ? "" : c.name)}
              className={
                category === c.name
                  ? "btn-accent inline-flex items-center gap-1 rounded-full px-3 py-1.5 text-xs font-bold"
                  : "inline-flex items-center gap-1 rounded-full border border-app px-3 py-1.5 text-xs font-bold hover:bg-tertiary"
              }
            >
              <Tag size={12} />
              {c.name}
              <span className="opacity-70">{c.count.toLocaleString("ja-JP")}</span>
            </button>
          ))}
        </div>
      )}

      <div
        className={
          showRecent
            ? "mt-5 grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_340px]"
            : "mt-5"
        }
      >
      {showRecent && (
        <aside id="recent" className="order-first scroll-mt-4 lg:order-last lg:sticky lg:top-4">
          <h2 className="flex items-center gap-1.5 text-sm font-bold">
            <Clock size={15} />
            最近の更新
          </h2>
          <ul className="mt-2 divide-y divide-app overflow-hidden rounded-xl border border-app bg-secondary">
            {recent.map((r) => (
              <li key={r.id}>
                <Link
                  href={`/wiki/${encodeURIComponent(r.slug)}`}
                  className="block px-4 py-2.5 hover:bg-tertiary transition-colors"
                >
                  <span className="block truncate text-sm font-semibold">
                    {r.title}
                  </span>
                  <span className="mt-0.5 flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
                  <span
                    className={`text-xs font-bold ${
                      r.charsAdded > 0
                        ? "text-ok"
                        : r.charsAdded < 0
                          ? "text-error"
                          : "text-muted"
                    }`}
                  >
                    {r.charsAdded > 0
                      ? `+${r.charsAdded.toLocaleString("ja-JP")}`
                      : r.charsAdded.toLocaleString("ja-JP")}
                    文字
                  </span>
                  <span className="text-xs text-muted">{editorName(r.editor)}</span>
                  {r.editSummary && (
                    <span className="min-w-0 max-w-full truncate text-xs text-muted">
                      {r.editSummary}
                    </span>
                  )}
                  <span className="shrink-0 text-xs text-muted">
                    {formatWikiDateTime(r.createdAt)}
                  </span>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </aside>
      )}

        <div className="order-last min-w-0 lg:order-first">
      {data && !error && (
        <p className="text-xs text-muted">
          {category && <span className="font-bold">カテゴリ「{category}」・</span>}
          {pages.length}件表示中
        </p>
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
        <div className="mt-4 rounded-xl border border-app bg-secondary px-4 py-8 text-center">
          <p className="text-sm text-muted">
            {q || category ? "記事が見つかりませんでした" : "記事がまだありません"}
          </p>
          {filtering && (
            <button
              type="button"
              onClick={() => {
                setQInput("");
                selectCategory("");
              }}
              className="mt-3 rounded-full border border-app px-4 py-2 text-sm font-bold hover:bg-tertiary"
            >
              絞り込みを解除
            </button>
          )}
          {me && (
            <Link
              href={q ? `/wiki/new?title=${encodeURIComponent(q)}` : "/wiki/new"}
              className="btn-accent ml-2 mt-3 inline-flex items-center gap-1 rounded-full px-4 py-2 text-sm font-bold"
            >
              <Plus size={14} />
              {q ? `「${q}」の記事を作る` : "最初の記事を作る"}
            </Link>
          )}
        </div>
      ) : (
        <>
          <ul className={compact ? "mt-3 grid gap-1.5" : `mt-3 grid gap-3 ${cardGrid}`}>
            {pages.map((p) => (
              <li
                key={p.slug}
                className={`flex h-full flex-col rounded-xl border border-app bg-secondary hover:bg-tertiary transition-colors ${compact ? "px-4 py-2" : "p-4"}`}
              >
                <Link href={`/wiki/${encodeURIComponent(p.slug)}`} className="flex flex-1 flex-col">
                  <span className="block text-[15px] font-bold">{p.title}</span>
                  {!compact && p.summary && (
                    <span className="mt-1 block text-xs text-muted line-clamp-3">{p.summary}</span>
                  )}
                  <span className="mt-auto flex flex-wrap items-center gap-x-3 gap-y-0.5 pt-2.5 text-xs text-muted">
                    <span className="inline-flex items-center gap-1">
                      <Eye size={13} />
                      {p.viewCount.toLocaleString("ja-JP")}
                    </span>
                    <span>{p.charCount.toLocaleString("ja-JP")}文字</span>
                    <span>{formatWikiDate(p.updatedAt)}</span>
                    <span>{p.author?.displayName ?? ""}</span>
                  </span>
                </Link>
                {!compact && p.categories && p.categories.length > 0 && (
                  <span className="mt-3 flex flex-wrap gap-1.5">
                    {p.categories.map((name) => (
                      <button
                        key={name}
                        type="button"
                        onClick={() => selectCategory(name)}
                        className={
                          category === name
                            ? "btn-accent inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-bold"
                            : "inline-flex items-center gap-1 rounded-full border border-app px-2.5 py-1 text-xs font-bold hover:bg-secondary"
                        }
                      >
                        <Tag size={11} />
                        {name}
                      </button>
                    ))}
                  </span>
                )}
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
      </div>
      </div>
    </div>
  );
}

export default function WikiListPage() {
  return (
    <Suspense fallback={<p className="p-4 text-sm text-muted">読み込み中…</p>}>
      <WikiListPageInner />
    </Suspense>
  );
}
