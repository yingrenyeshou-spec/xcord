// Wiki 記事表示。GET /api/wiki/[slug] を読む。
// レイアウトはヒカマーWiki風: 上部にWiki内検索+タブ、左に目次サイドバー(lg以上)、
// 本文は広く取り、{{infobox}} は本文内の float-right のまま右に回り込む。
"use client";
import { Suspense, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import useSWR from "swr";
import {
  ArrowUp,
  BookOpen,
  Bookmark,
  Check,
  Clock,
  Eye,
  Flame,
  History,
  Link2,
  List,
  Pencil,
  Plus,
  Search,
  Shuffle,
  Tag,
  Trophy,
  Type,
} from "lucide-react";
import {
  WIKI_BOOKMARKS_KEY,
  WIKI_BOOKMARKS_MAX,
  WIKI_FONT_KEY,
  WIKI_RECENT_KEY,
  WIKI_RECENT_MAX,
  loadWikiList,
  pushWikiEntry,
  saveWikiList,
  wikiReadMinutes,
} from "@/lib/wikiLocal";
import { extractMarkdownHeadings, renderAiMarkdown } from "@/lib/aiMarkdown";
import { isAllowedPostImageUrl } from "@/lib/imagekitUrl";
import { useMe } from "@/hooks/useSharedData";
import {
  extractWikiCategories,
  fetchRandomWikiSlug,
  formatWikiDate,
  formatWikiDateTime,
  wikiFetcher,
  type WikiCategory,
  type WikiPageDetail,
  type WikiRecentRevision,
} from "../wikiTypes";

type WikiTopArticle = {
  slug: string;
  title: string;
  viewCount: number;
};

type WikiTopEditor = {
  user: { id: string; displayName: string; avatarUrl?: string | null };
  edits: number;
  score: number;
};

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
  // 目次の下を埋めるサイドバー用。どれも既存APIで、失敗しても記事表示は止めない。
  const { data: recentData } = useSWR("/api/wiki/recent?limit=8", wikiFetcher);
  const recent: WikiRecentRevision[] = (
    Array.isArray(recentData?.revisions) ? recentData.revisions : []
  ).slice(0, 8);
  const { data: topData } = useSWR("/api/wiki/top?limit=5", wikiFetcher);
  const topArticles: WikiTopArticle[] = (
    Array.isArray(topData?.articles) ? topData.articles : []
  ).filter((a: WikiTopArticle) => a.slug !== slug);
  const { data: categoriesData } = useSWR("/api/wiki/categories", wikiFetcher);
  const allCategories: WikiCategory[] = (
    Array.isArray(categoriesData?.categories) ? categoriesData.categories : []
  ).slice(0, 12);
  const { data: editorsData } = useSWR("/api/wiki/editors?limit=5", wikiFetcher);
  const topEditors: WikiTopEditor[] = Array.isArray(editorsData?.editors)
    ? editorsData.editors
    : [];
  const { data: backlinksData } = useSWR<{ pages: { slug: string; title: string }[] }>(
    slug && data ? `/api/wiki/${encodeURIComponent(slug)}/backlinks` : null,
    wikiFetcher,
  );
  const backlinks = Array.isArray(backlinksData?.pages) ? backlinksData.pages : [];
  const bodyRef = useRef<HTMLDivElement | null>(null);

  // 赤リンク: 本文中の /wiki/xxx リンクのうち存在しない記事を赤く表示し、
  // クリックで新規作成画面へ送る。失敗しても本文表示は止めない。
  useEffect(() => {
    const root = bodyRef.current;
    if (!root || !data) return;
    const anchors = [...root.querySelectorAll<HTMLAnchorElement>('a[href^="/wiki/"]')];
    const bySlug = new Map<string, HTMLAnchorElement[]>();
    for (const a of anchors) {
      const m = /^\/wiki\/([a-z0-9-]+)\/?$/i.exec(a.getAttribute("href") ?? "");
      if (!m) continue;
      const key = m[1].toLowerCase();
      if (["new", "editors"].includes(key)) continue;
      bySlug.set(key, [...(bySlug.get(key) ?? []), a]);
    }
    if (bySlug.size === 0) return;
    const ctrl = new AbortController();
    const slugs = [...bySlug.keys()].slice(0, 50);
    fetch(`/api/wiki/exists?slugs=${encodeURIComponent(slugs.join(","))}`, { signal: ctrl.signal })
      .then((r) => (r.ok ? r.json() : null))
      .then((res) => {
        const missing: unknown = res?.missing;
        if (!Array.isArray(missing)) return;
        for (const key of missing) {
          for (const a of bySlug.get(String(key)) ?? []) {
            a.setAttribute("href", `/wiki/new?title=${encodeURIComponent(a.textContent || String(key))}&slug=${encodeURIComponent(String(key))}`);
            a.setAttribute("title", "この記事はまだありません (クリックで作成)");
            a.style.color = "var(--error, #dc2626)";
          }
        }
      })
      .catch(() => {});
    return () => ctrl.abort();
  }, [data]);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [bookmarked, setBookmarked] = useState(false);
  const [largeFont, setLargeFont] = useState(false);
  const [linkCopied, setLinkCopied] = useState(false);
  const [readRatio, setReadRatio] = useState(0);
  const pageSlug = data?.slug;
  const pageTitle = data?.title;

  useEffect(() => {
    try {
      setLargeFont(localStorage.getItem(WIKI_FONT_KEY) === "1");
    } catch {
      /* 読めなくても標準の文字サイズ */
    }
  }, []);

  // 開いた記事を「最近見た記事」に残し、ブックマーク状態を読む。
  useEffect(() => {
    if (!pageSlug || !pageTitle) return;
    const entry = { slug: pageSlug, title: pageTitle };
    saveWikiList(WIKI_RECENT_KEY, pushWikiEntry(loadWikiList(WIKI_RECENT_KEY), entry, WIKI_RECENT_MAX));
    setBookmarked(loadWikiList(WIKI_BOOKMARKS_KEY).some((e) => e.slug === pageSlug));
    setReadRatio(0);
    scrollRef.current?.scrollTo({ top: 0 });
  }, [pageSlug, pageTitle]);

  function toggleBookmark() {
    if (!pageSlug || !pageTitle) return;
    const list = loadWikiList(WIKI_BOOKMARKS_KEY);
    const next = bookmarked
      ? list.filter((e) => e.slug !== pageSlug)
      : pushWikiEntry(list, { slug: pageSlug, title: pageTitle }, WIKI_BOOKMARKS_MAX);
    saveWikiList(WIKI_BOOKMARKS_KEY, next);
    setBookmarked(!bookmarked);
  }

  function toggleLargeFont() {
    setLargeFont(!largeFont);
    try {
      localStorage.setItem(WIKI_FONT_KEY, largeFont ? "0" : "1");
    } catch {
      /* 保存できなくても切り替えはする */
    }
  }

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(window.location.origin + window.location.pathname);
      setLinkCopied(true);
      window.setTimeout(() => setLinkCopied(false), 2000);
    } catch {
      /* クリップボードが使えない環境では何もしない */
    }
  }

  function onScroll(e: React.UIEvent<HTMLDivElement>) {
    const el = e.currentTarget;
    const max = el.scrollHeight - el.clientHeight;
    setReadRatio(max > 0 ? Math.min(1, Math.round((el.scrollTop / max) * 100) / 100) : 0);
  }

  const toolClass = "inline-flex items-center gap-1 rounded-full border border-app px-3 py-1.5 text-xs font-bold hover:bg-tertiary";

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

  const sideSectionClass = "rounded-xl border border-app bg-secondary px-4 py-3";
  const sideTitleClass = "flex items-center gap-1.5 text-sm font-bold";
  const editorName = (editor: WikiRecentRevision["editor"]) =>
    typeof editor === "string" ? editor : editor?.displayName ?? "";

  // 目次の下の空白を埋めるブロック群。デスクトップは左サイドバー、
  // モバイルは記事の下に同じものを出す（目次だけはモバイル側で別表示）。
  const renderSideBlocks = (includeToc: boolean) => (
    <>
      {includeToc && hasToc && (
        <section className={sideSectionClass}>
          <p className="text-sm font-bold">目次</p>
          {renderTocList()}
        </section>
      )}
      {recent.length > 0 && (
        <section className={sideSectionClass}>
          <h2 className={sideTitleClass}>
            <Clock size={15} />
            最近の更新
          </h2>
          <ul className="mt-2 space-y-2">
            {recent.map((r) => (
              <li key={r.id}>
                <Link
                  href={`/wiki/${encodeURIComponent(r.slug)}`}
                  className="block rounded-lg px-1 py-0.5 hover:bg-tertiary"
                >
                  <span className="block truncate text-sm font-semibold">{r.title}</span>
                  <span className="mt-0.5 flex flex-wrap items-baseline gap-x-2 text-xs text-muted">
                    <span
                      className={`font-bold ${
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
                    <span className="truncate">{editorName(r.editor)}</span>
                    <span className="shrink-0">{formatWikiDate(r.createdAt)}</span>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
      {topArticles.length > 0 && (
        <section className={sideSectionClass}>
          <h2 className={sideTitleClass}>
            <Flame size={15} />
            人気記事
          </h2>
          <ol className="mt-2 space-y-2">
            {topArticles.map((a, i) => (
              <li key={a.slug}>
                <Link
                  href={`/wiki/${encodeURIComponent(a.slug)}`}
                  className="flex items-baseline gap-2 rounded-lg px-1 py-0.5 hover:bg-tertiary"
                >
                  <span className="w-4 shrink-0 text-sm font-bold text-muted">{i + 1}</span>
                  <span className="min-w-0 flex-1 truncate text-sm font-semibold">{a.title}</span>
                  <span className="inline-flex shrink-0 items-center gap-0.5 text-xs text-muted">
                    <Eye size={12} />
                    {a.viewCount.toLocaleString("ja-JP")}
                  </span>
                </Link>
              </li>
            ))}
          </ol>
        </section>
      )}
      {allCategories.length > 0 && (
        <section className={sideSectionClass}>
          <h2 className={sideTitleClass}>
            <Tag size={15} />
            カテゴリ
          </h2>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {allCategories.map((c) => (
              <Link
                key={c.name}
                href={`/wiki?category=${encodeURIComponent(c.name)}`}
                className="inline-flex items-center gap-1 rounded-full border border-app px-2.5 py-1 text-xs font-bold hover:bg-tertiary"
              >
                {c.name}
                <span className="text-muted">{c.count}</span>
              </Link>
            ))}
          </div>
        </section>
      )}
      {topEditors.length > 0 && (
        <section className={sideSectionClass}>
          <h2 className={sideTitleClass}>
            <Trophy size={15} />
            編集者ランキング
          </h2>
          <ol className="mt-2 space-y-2">
            {topEditors.map((e, i) => (
              <li key={e.user.id} className="flex items-center gap-2 px-1">
                <span className="w-4 shrink-0 text-sm font-bold text-muted">{i + 1}</span>
                {e.user.avatarUrl && isAllowedPostImageUrl(e.user.avatarUrl, { requireImageExtension: true }) ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={e.user.avatarUrl}
                    alt=""
                    className="h-6 w-6 shrink-0 rounded-full object-cover"
                  />
                ) : (
                  <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-tertiary text-xs font-bold">
                    {e.user.displayName.slice(0, 1)}
                  </span>
                )}
                <span className="min-w-0 flex-1 truncate text-sm font-semibold">
                  {e.user.displayName}
                </span>
                <span className="shrink-0 text-xs text-muted">{e.edits}回</span>
              </li>
            ))}
          </ol>
          <Link href="/wiki/editors" className="mt-2 inline-block px-1 text-xs font-bold text-accent hover:underline">
            ランキングを見る
          </Link>
        </section>
      )}
      <section className={sideSectionClass}>
        <div className="flex flex-col gap-1.5">
          <button
            type="button"
            onClick={goRandom}
            disabled={randomLoading}
            className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-left text-sm font-bold hover:bg-tertiary disabled:opacity-50"
          >
            <Shuffle size={15} />
            {randomLoading ? "抽選中…" : "ランダム記事"}
          </button>
          <Link
            href="/wiki/new"
            className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-sm font-bold hover:bg-tertiary"
          >
            <Plus size={15} />
            新規作成
          </Link>
          <Link
            href="/wiki"
            className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-sm font-bold hover:bg-tertiary"
          >
            <List size={15} />
            Wiki一覧
          </Link>
        </div>
      </section>
    </>
  );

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
    <div ref={scrollRef} onScroll={onScroll} className="flex-1 min-h-0 w-full overflow-y-auto">
      {/* 読んでいる位置のバー */}
      <div className="sticky top-0 z-30 h-1" aria-hidden>
        <div className="h-full bg-[var(--accent)]" style={{ width: `${readRatio * 100}%` }} />
      </div>
      {readRatio > 0.2 && (
        <button
          type="button"
          onClick={() => scrollRef.current?.scrollTo({ top: 0, behavior: "smooth" })}
          className="fixed bottom-24 right-4 z-30 flex h-11 w-11 items-center justify-center rounded-full border border-app bg-secondary shadow-lg"
          aria-label="ページの上へ戻る"
          title="ページの上へ戻る"
        >
          <ArrowUp size={18} />
        </button>
      )}
      <div className="mx-auto w-full max-w-7xl px-4 py-4 sm:px-6 lg:px-8 lg:py-6">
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
            <span>{data.content.length.toLocaleString("ja-JP")}文字・約{wikiReadMinutes(data.content.length)}分</span>
            <span>最終更新 {formatWikiDateTime(data.updatedAt)}</span>
            <span>作成 {data.author?.displayName ?? ""}</span>
            {data.lastEditor && data.lastEditor.id !== data.author?.id && (
              <span>最終編集 {data.lastEditor.displayName}</span>
            )}
          </div>

          <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" onClick={toggleBookmark} aria-pressed={bookmarked} className={toolClass}>
              <Bookmark size={14} className={bookmarked ? "fill-current text-[var(--accent)]" : ""} />
              {bookmarked ? "ブックマーク済み" : "ブックマーク"}
            </button>
            <button type="button" onClick={() => void copyLink()} className={toolClass}>
              {linkCopied ? <Check size={14} /> : <Link2 size={14} />}
              {linkCopied ? "コピーしました" : "リンクをコピー"}
            </button>
            <button type="button" onClick={toggleLargeFont} aria-pressed={largeFont} className={toolClass}>
              <Type size={14} />
              {largeFont ? "文字: 大" : "文字: 標準"}
            </button>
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

          {/* 左: 目次+最近の更新等サイドバー（lg以上・sticky） / 右: 本文（flex-1、infoboxは本文内float-right） */}
          <div className="mt-4 lg:flex lg:items-start lg:gap-8">
            <aside className="hidden w-60 shrink-0 lg:sticky lg:top-4 lg:block lg:max-h-[calc(100dvh-2rem)] lg:overflow-y-auto">
              <div className="flex flex-col gap-4 pb-1">{renderSideBlocks(true)}</div>
            </aside>
            <div className="min-w-0 flex-1">
              {hasToc && (
                <details className="mb-4 rounded-xl border border-app bg-secondary px-4 py-3 lg:hidden">
                  <summary className="cursor-pointer text-sm font-bold">目次</summary>
                  {renderTocList()}
                </details>
              )}
              <div ref={bodyRef} className={`flow-root min-w-0 break-words ${largeFont ? "text-lg leading-loose" : "text-[15px] leading-relaxed lg:text-base"}`}>
                {renderAiMarkdown(data.content)}
              </div>
            </div>
          </div>

          {renderCategories()}
          {backlinks.length > 0 && (
            <section aria-label="この記事へのリンク" className="mt-4 border-t border-app pt-4">
              <h2 className="flex items-center gap-1.5 text-sm font-bold">
                <List size={14} />
                リンク元の記事
              </h2>
              <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
                {backlinks.map((b) => (
                  <li key={b.slug}>
                    <Link href={`/wiki/${encodeURIComponent(b.slug)}`} className="text-sm text-accent hover:underline">
                      {b.title}
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {/* モバイルはサイドバー分を記事の下に。目次は本文上の折りたたみと重複させない */}
          <div className="mt-6 grid gap-4 sm:grid-cols-2 lg:hidden">
            {renderSideBlocks(false)}
          </div>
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
