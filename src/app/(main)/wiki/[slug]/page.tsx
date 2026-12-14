// Wiki 記事表示。GET /api/wiki/[slug] を読む。
// レイアウトはヒカマーWiki風: 上部にWiki内検索+タブ、左に目次サイドバー(lg以上)、
// 本文は広く取り、{{infobox}} は本文内の float-right のまま右に回り込む。
"use client";
import { Suspense, useState } from "react";
import Link from "next/link";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import useSWR from "swr";
import {
  BookOpen,
  Clock,
  Eye,
  History,
  List,
  Pencil,
  Search,
  Shuffle,
  Tag,
} from "lucide-react";
import { extractMarkdownHeadings, renderAiMarkdown } from "@/lib/aiMarkdown";
import { useMe } from "@/hooks/useSharedData";
import {
  extractWikiCategories,
  fetchRandomWikiSlug,
  formatWikiDateTime,
  wikiFetcher,
  type WikiPageDetail,
} from "../wikiTypes";

function WikiArticlePageInner() {
  const router = useRouter();
  const params = useParams();
  const searchParams = useSearchParams();
  const [randomLoading, setRandomLoading] = useState(false);
  const [randomError, setRandomError] = useState(false);
  const [searchInput, setSearchInput] = useState("");
  const slug = typeof params?.slug === "string" ? params.slug : "";
  const { data, error } = useSWR<WikiPageDetail>(
    slug ? `/api/wiki/${encodeURIComponent(slug)}` : null,
    wikiFetcher,
  );
  const { data: me } = useMe();
  const justPublished = searchParams.get("published") === "1";
  const headings = data ? extractMarkdownHeadings(data.content) : [];
  const hasToc = headings.length > 1;
  const is404 = (error as any)?.status === 404;
  // カテゴリは本文の [[カテゴリ:X]] から抽出（APIの categories があれば併合）。
  const categories = data
    ? [...new Set([...(data.categories ?? []), ...extractWikiCategories(data.content)])]
    : [];

  async function goRandom() {
    if (randomLoading) return;
    setRandomLoading(true);
    setRandomError(false);
    try {
      const next = await fetchRandomWikiSlug(slug);
      router.push(`/wiki/${encodeURIComponent(next)}`);
    } catch {
      setRandomError(true);
      setRandomLoading(false);
    }
  }

  function submitSearch(e: React.FormEvent) {
    e.preventDefault();
    const q = searchInput.trim();
    router.push(q ? `/wiki?q=${encodeURIComponent(q)}` : "/wiki");
  }

  // 番号付き目次（1 / 1.1 / 1.2 …）。デスクトップ左サイドバーとモバイル折りたたみで共用。
  const renderTocList = () => {
    const counters = [0, 0, 0, 0, 0, 0];
    const minLevel = Math.min(...headings.map((h) => h.level));
    return (
      <ol className="mt-1.5 space-y-1">
        {headings.map((h) => {
          const depth = h.level - minLevel;
          counters[depth] += 1;
          for (let d = depth + 1; d < counters.length; d++) counters[d] = 0;
          const num = counters.slice(0, depth + 1).join(".");
          return (
            <li key={h.id} style={{ paddingLeft: `${depth * 16}px` }}>
              <a href={`#${h.id}`} className="text-sm break-words hover:underline">
                <span className="mr-1.5 text-muted">{num}</span>
                <span className="text-accent">{h.text}</span>
              </a>
            </li>
          );
        })}
      </ol>
    );
  };

  const renderCategories = () =>
    categories.length > 0 ? (
      <div className="mt-6 flex flex-wrap items-center gap-1.5 border-t border-app pt-4">
        <Tag size={14} className="shrink-0 text-muted" />
        {categories.map((name) => (
          <Link
            key={name}
            href={`/wiki?category=${encodeURIComponent(name)}`}
            className="inline-flex items-center gap-1 rounded-full border border-app px-3 py-1.5 text-xs font-bold hover:bg-tertiary"
          >
            {name}
          </Link>
        ))}
      </div>
    ) : null;

  const renderBottomNav = () => (
    <>
      <nav
        className={`flex flex-wrap gap-2 ${categories.length > 0 ? "mt-4" : "mt-6 border-t border-app pt-4"}`}
      >
        <Link
          href="/wiki"
          className="inline-flex items-center gap-1 rounded-full border border-app px-3 py-2.5 text-sm font-bold hover:bg-tertiary"
        >
          <List size={14} />
          Wiki一覧
        </Link>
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
          href="/wiki#recent"
          className="inline-flex items-center gap-1 rounded-full border border-app px-3 py-2.5 text-sm font-bold hover:bg-tertiary"
        >
          <Clock size={14} />
          最近の更新
        </Link>
      </nav>
      {randomError && (
        <p className="mt-2 text-sm text-error">ランダム記事を取得できませんでした</p>
      )}
    </>
  );

  const tabClass = (active: boolean) =>
    `inline-flex items-center gap-1.5 rounded-t-lg border px-3 py-2 text-sm font-bold ${
      active
        ? "border-app border-b-transparent bg-secondary"
        : "border-transparent text-secondary hover:bg-tertiary"
    }`;

  return (
    <div className="flex-1 min-h-0 w-full overflow-y-auto"><div className="mx-auto w-full max-w-7xl px-4 py-4 sm:px-6 lg:px-8 lg:py-6">
      {/* 上部バー: Wiki名 + Wiki内検索（Enterで一覧の q 検索へ） */}
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <Link href="/wiki" className="inline-flex items-center gap-2 font-serif text-lg font-bold">
          <BookOpen size={20} className="shrink-0" />
          xcord Wiki
        </Link>
        <form onSubmit={submitSearch} role="search" className="relative w-full sm:w-72">
          <input
            type="search"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder="Wiki内を検索"
            aria-label="Wiki内を検索"
            className="w-full rounded-lg border border-app bg-secondary py-2 pr-10 pl-3 text-sm outline-none placeholder:text-[var(--text-muted)] focus:ring-2 focus:ring-[var(--accent)]"
          />
          <button
            type="submit"
            aria-label="検索"
            className="absolute top-1/2 right-1 -translate-y-1/2 rounded-md p-1.5 text-muted hover:bg-tertiary"
          >
            <Search size={16} />
          </button>
        </form>
      </div>

      {error ? (
        is404 ? (
          <div>
            <p className="mt-4 text-sm text-muted">記事が見つかりませんでした</p>
            <div className="mt-3 flex flex-wrap gap-4">
              <Link href="/wiki" className="text-sm font-bold text-accent">
                Wiki一覧へ戻る
              </Link>
              <Link
                href={`/wiki/new?title=${encodeURIComponent(slug)}`}
                className="text-sm font-bold text-accent"
              >
                このタイトルで新規作成する
              </Link>
            </div>
          </div>
        ) : (
          <p className="mt-4 text-sm text-muted">読み込みに失敗しました</p>
        )
      ) : !data ? (
        <p className="mt-4 text-sm text-muted">読み込み中…</p>
      ) : (
        <>
          {justPublished && (
            <p className="mb-3 rounded-xl border border-app bg-secondary px-4 py-2.5 text-sm font-bold">
              公開しました
            </p>
          )}
          <div className="flex items-start gap-2 border-b border-app pb-2">
            <h1 className="min-w-0 flex-1 font-serif text-2xl font-bold break-words lg:text-3xl">{data.title}</h1>
            {data.status === "draft" && (
              <span className="shrink-0 rounded-full border border-app bg-secondary px-2 py-0.5 text-xs font-bold text-warn">
                下書き
              </span>
            )}
          </div>

          {data.summary && <p className="mt-2 text-sm text-secondary lg:text-base">{data.summary}</p>}

          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted">
            <span className="inline-flex items-center gap-1">
              <Eye size={13} />
              {data.viewCount.toLocaleString("ja-JP")}
            </span>
            <span>{data.content.length.toLocaleString("ja-JP")}文字</span>
            <span>最終更新 {formatWikiDateTime(data.updatedAt)}</span>
            <span>作成 {data.author?.displayName ?? ""}</span>
            {data.lastEditor && data.lastEditor.id !== data.author?.id && (
              <span>最終編集 {data.lastEditor.displayName}</span>
            )}
          </div>

          {/* タブ風ナビ: 記事（現在）/ 履歴 / 編集 / ランダム / Wiki一覧 */}
          <nav aria-label="記事メニュー" className="mt-4 flex flex-wrap gap-1 border-b border-app">
            <span aria-current="page" className={tabClass(true)}>
              <BookOpen size={14} />
              記事
            </span>
            <Link href={`/wiki/${encodeURIComponent(data.slug)}/history`} className={tabClass(false)}>
              <History size={14} />
              履歴
            </Link>
            {me ? (
              <Link href={`/wiki/${encodeURIComponent(data.slug)}/edit`} className={tabClass(false)}>
                <Pencil size={14} />
                編集
              </Link>
            ) : (
              <Link href="/login" className={tabClass(false)}>
                <Pencil size={14} />
                ログインして編集
              </Link>
            )}
            <button
              type="button"
              onClick={goRandom}
              disabled={randomLoading}
              className={`${tabClass(false)} disabled:opacity-50`}
            >
              <Shuffle size={14} />
              {randomLoading ? "抽選中…" : "ランダム"}
            </button>
            <Link href="/wiki" className={tabClass(false)}>
              <List size={14} />
              Wiki一覧
            </Link>
          </nav>
          {randomError && (
            <p className="mt-2 text-sm text-error">ランダム記事を取得できませんでした</p>
          )}

          {/* 左: 目次サイドバー（lg以上・sticky） / 右: 本文（flex-1、infoboxは本文内float-right） */}
          <div className="mt-4 lg:flex lg:items-start lg:gap-8">
            {hasToc && (
              <aside className="hidden w-60 shrink-0 lg:sticky lg:top-4 lg:block lg:max-h-[calc(100dvh-10rem)] lg:overflow-y-auto">
                <div className="rounded-xl border border-app bg-secondary px-4 py-3">
                  <p className="text-sm font-bold">目次</p>
                  {renderTocList()}
                </div>
              </aside>
            )}
            <div className="min-w-0 flex-1">
              {hasToc && (
                <details className="mb-4 rounded-xl border border-app bg-secondary px-4 py-3 lg:hidden">
                  <summary className="cursor-pointer text-sm font-bold">目次</summary>
                  {renderTocList()}
                </details>
              )}
              <div className="flow-root min-w-0 text-[15px] leading-relaxed break-words lg:text-base">
                {renderAiMarkdown(data.content)}
              </div>
            </div>
          </div>

          {renderCategories()}
          {renderBottomNav()}
        </>
      )}
      </div>
    </div>
  );
}

export default function WikiArticlePage() {
  return (
    <Suspense fallback={<p className="p-4 text-sm text-muted">読み込み中…</p>}>
      <WikiArticlePageInner />
    </Suspense>
  );
}
