"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import useSWR from "swr";
import Link from "next/link";
import { Sparkles } from "lucide-react";
import PostComposer from "@/components/PostComposer";
import PostCard from "@/components/PostCard";
import StoriesBar from "@/components/StoriesBar";
import { getSocket } from "@/lib/socket";
import Avatar from "@/components/Avatar";
import UserBadge from "@/components/UserBadge";
import { useScrollMemory } from "@/hooks/useScrollMemory";
import { useSession } from "next-auth/react";

const fetcher = (url: string) => fetch(url).then((r) => r.json());
const PAGE_SIZE = 50;

export default function HomePage() {
  // P2-1: ホーム (純粋な時系列・既定) / おすすめ (重み付きランキング・オプトイン) /
  // フォロー中 (時系列)。おすすめは初回 50 件のみで追加読み込みなし。
  const [scope, setScope] = useState<"all" | "recommended" | "following">("all");
  const [posts, setPosts] = useState<any[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const { data: session } = useSession();
  const [livePostId, setLivePostId] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);

  useScrollMemory(scrollRef, `home:${scope}`, !!posts);

  // scope(タブ)ごとに最初のページを読み込む。以後は下端に到達するたびに
  // 追加ページをカーソルページネーションで読み込み、際限なく遡れるようにする。
  const loadFirstPage = useCallback(async () => {
    setPosts(null);
    setHasMore(true);
    const data = await fetcher(`/api/posts?scope=${scope}`);
    const list = Array.isArray(data) ? data : [];
    setPosts(list);
    setCursor(list.length > 0 ? list[list.length - 1].createdAt : null);
    // P2-1: おすすめはスコア順の初回 50 件のみ (カーソルでの追加読み込みなし)。
    setHasMore(scope === "recommended" ? false : list.length >= PAGE_SIZE);
  }, [scope]);

  useEffect(() => {
    loadFirstPage();
  }, [loadFirstPage]);

  
  const prependPost = useCallback((post: any) => {
    if (!post?.id || post.parentId) return;
    setPosts((prev) => {
      // 初回読込中はAPIの正規レスポンスを優先し、完了済みの一覧だけを即時更新する。
      if (!prev) return prev;
      const postKey = post.repostId ? `rp-${post.repostId}` : post.id;
      const withoutDuplicate = prev.filter((item: any) => (item.repostId ? `rp-${item.repostId}` : item.id) !== postKey);
      return [post, ...withoutDuplicate];
    });
  }, []);
  // P2-1: 「興味なし」を送り、表示からも即座に外す (解除は /api/feed/hide の
  // DELETE 経由で後から可能だが、ホーム画面に解除 UI は置かない)。
  const handleNotInterested = useCallback(async (kind: "post" | "author", post: any) => {
    try {
      await fetch("/api/feed/hide", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(kind === "post" ? { postId: post.id } : { authorId: post.author?.id }),
      });
    } catch {
      // 送信に失敗しても表示からは外す (次回読み込みで復活する可能性あり)。
    }
    setPosts((prev) =>
      (prev || []).filter((p: any) =>
        kind === "post" ? p.id !== post.id : p.author?.id !== post.author?.id
      )
    );
  }, []);

  const loadMore = useCallback(async () => {
    // P2-1: おすすめは初回のみのため追加読み込みしない。
    if (scope === "recommended") return;
    if (loadingMore || !hasMore || !cursor) return;
    setLoadingMore(true);
    try {
      const data = await fetcher(`/api/posts?scope=${scope}&cursor=${encodeURIComponent(cursor)}`);
      const list = Array.isArray(data) ? data : [];
      setPosts((prev) => {
        const existingIds = new Set((prev || []).map((p: any) => p.repostId ? `rp-${p.repostId}` : p.id));
        const fresh = list.filter((p: any) => !existingIds.has(p.repostId ? `rp-${p.repostId}` : p.id));
        return [...(prev || []), ...fresh];
      });
      setCursor(list.length > 0 ? list[list.length - 1].createdAt : cursor);
      setHasMore(list.length >= PAGE_SIZE);
    } finally {
      setLoadingMore(false);
    }
  }, [scope, cursor, hasMore, loadingMore]);

  useEffect(() => {
    const el = sentinelRef.current;
    if (!el) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0].isIntersecting) loadMore();
      },
      { rootMargin: "800px" }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [loadMore]);

  useEffect(() => {
    const s = getSocket();
    const onNew = (post: any) => {
      // フォロー中・おすすめタブはサーバー側の条件で再判定する。
      // ホーム (時系列) タブでは受信した整形済み投稿を先頭へ即時挿入する。
      if (scope !== "all") {
        loadFirstPage();
        return;
      }
      prependPost(post);
      setLivePostId(post.id);
      window.setTimeout(() => setLivePostId((id) => (id === post.id ? null : id)), 5200);
    };
    s.on("post:new", onNew);
    return () => {
      s.off("post:new", onNew);
    };
  }, [scope, loadFirstPage, prependPost]);

  return (
    <div className="flex-1 overflow-hidden flex justify-center bg-primary min-w-0">
      <div ref={scrollRef} className="timeline-shell flex-1 overflow-y-auto min-w-0">
        <header className="sticky top-0 bg-primary/90 backdrop-blur-xl border-b border-app z-10">
          <div className="px-4 pt-3.5 pb-1 flex items-center justify-between">
            <span className="font-black text-xl tracking-tight">ホーム</span>
            <Link
              href="/studio"
              className="md:hidden text-muted hover:text-[var(--accent)] transition-colors press-scale"
              aria-label="Xcord AI Studio"
              title="Xcord AI Studio"
            >
              <Sparkles size={22} />
            </Link>
          </div>
          <div className="flex relative">
            <TabBtn active={scope === "all"} onClick={() => setScope("all")}>ホーム</TabBtn>
            <TabBtn active={scope === "recommended"} onClick={() => setScope("recommended")}>おすすめ</TabBtn>
            <TabBtn active={scope === "following"} onClick={() => setScope("following")}>フォロー中</TabBtn>
          </div>
        </header>

        <StoriesBar />

        <div id="mobile-compose-anchor" className="hidden md:block">
          <PostComposer onPosted={prependPost} />
        </div>

        {!posts && <TimelineSkeleton />}
        {posts?.length === 0 && <div className="p-8 text-center text-muted animate-fade-in">まだ投稿がありません</div>}
        {posts?.map((p: any, i: number) => (
          <div key={p.repostId ? `rp-${p.repostId}` : p.id} className={livePostId === p.id ? "post-live-in" : ""}>
            {livePostId === p.id && p.author?.id === session?.user?.id && (
              <div className="px-4 pt-2"><span className="live-post-badge">新しい投稿</span></div>
            )}
            <PostCard post={p} onDelete={() => loadFirstPage()} index={i} onNotInterested={handleNotInterested} />
          </div>
        ))}

        {posts && posts.length > 0 && (
          <div ref={sentinelRef} className="py-6 flex items-center justify-center">
            {loadingMore && <div className="text-sm text-muted animate-fade-in">読み込み中...</div>}
            {!hasMore && <div className="text-sm text-muted">これ以上の投稿はありません</div>}
          </div>
        )}
      </div>

      <RightSidebar />
    </div>
  );
}

function TimelineSkeleton() {
  return (
    <div>
      {[0, 1, 2, 3].map((i) => (
        <div key={i} className="border-b border-app px-4 py-3 flex gap-3 animate-fade-in" style={{ animationDelay: `${i * 60}ms` }}>
          <div className="w-10 h-10 rounded-full skeleton shrink-0" />
          <div className="flex-1 space-y-2 py-1">
            <div className="h-3 w-32 rounded skeleton" />
            <div className="h-3 w-full rounded skeleton" />
            <div className="h-3 w-2/3 rounded skeleton" />
          </div>
        </div>
      ))}
    </div>
  );
}

function TabBtn({ active, children, onClick }: any) {
  return (
    <button
      onClick={onClick}
      className={`flex-1 py-4 text-[15px] font-medium hover:bg-secondary/50 transition-colors relative focus-visible:outline-none
        ${active ? "text-primary font-bold" : "text-muted"}`}
    >
      {children}
      {active && (
        <span className="absolute bottom-0 left-1/2 -translate-x-1/2 h-[3px] w-16 accent-bg rounded-full animate-scale-in" />
      )}
    </button>
  );
}

function RightSidebar() {
  const [q, setQ] = useState("");
  const { data } = useSWR(q.length > 0 ? `/api/users/search?q=${encodeURIComponent(q)}` : null, fetcher);

  return (
    <aside className="right-rail hidden xl:block w-[360px] p-4 space-y-3 overflow-y-auto">
      <div className="card right-rail-card">
        <div className="flex items-center justify-between gap-3 mb-3">
          <div>
            <div className="font-black text-lg tracking-tight">ユーザーを探す</div>
            <div className="text-xs text-muted mt-0.5">名前や @ユーザー名で検索</div>
          </div>
        </div>
        <input className="input" aria-label="ユーザーを検索" placeholder="ユーザーを検索…" value={q} onChange={(e) => setQ(e.target.value)} />
        {data && data.length === 0 && q.trim() && (
          <div className="mt-3 p-3 rounded-2xl bg-tertiary text-sm text-muted text-center">ユーザーが見つかりません</div>
        )}
        {data && data.length > 0 && (
          <div className="mt-3 space-y-1">
            {data.map((u: any, i: number) => (
              <a
                key={u.id}
                href={`/profile/${u.username}`}
                className="flex items-center gap-3 p-3 rounded-2xl hover:bg-tertiary transition-colors animate-fade-up"
                style={{ animationDelay: `${i * 30}ms` }}
              >
                <Avatar src={u.avatarUrl} name={u.displayName} size={40} />
                <div className="text-sm min-w-0">
                  <div className="inline-flex items-center gap-1.5 font-medium truncate">
                    {u.displayName}
                    <UserBadge isPrivate={u.isPrivate} isVerified={u.isVerified} isAdmin={u.isAdmin} size={13} />
                  </div>
                  <div className="text-muted text-xs truncate">@{u.username}</div>
                </div>
              </a>
            ))}
          </div>
        )}
      </div>
    </aside>
  );
}