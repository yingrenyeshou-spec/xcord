"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import useSWR from "swr";
import PostComposer from "@/components/PostComposer";
import PostCard from "@/components/PostCard";
import { getSocket } from "@/lib/socket";
import Avatar from "@/components/Avatar";
import UserBadge from "@/components/UserBadge";
import { useScrollMemory } from "@/hooks/useScrollMemory";

const fetcher = (url: string) => fetch(url).then((r) => r.json());
const PAGE_SIZE = 50;

export default function HomePage() {
  const [scope, setScope] = useState<"all" | "following">("all");
  const [posts, setPosts] = useState<any[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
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
    setHasMore(list.length >= PAGE_SIZE);
  }, [scope]);

  useEffect(() => {
    loadFirstPage();
  }, [loadFirstPage]);

  const loadMore = useCallback(async () => {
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
    const onNew = () => loadFirstPage();
    s.on("post:new", onNew);
    return () => {
      s.off("post:new", onNew);
    };
  }, [loadFirstPage]);

  return (
    <div className="flex-1 overflow-hidden flex justify-center bg-primary min-w-0">
      <div ref={scrollRef} className="timeline-shell flex-1 overflow-y-auto min-w-0">
        <header className="sticky top-0 bg-primary/85 backdrop-blur border-b border-app z-10">
          <div className="px-4 pt-3 pb-1 font-bold text-xl">ホーム</div>
          <div className="flex relative">
            <TabBtn active={scope === "all"} onClick={() => setScope("all")}>おすすめ</TabBtn>
            <TabBtn active={scope === "following"} onClick={() => setScope("following")}>フォロー中</TabBtn>
          </div>
        </header>

        <PostComposer onPosted={() => loadFirstPage()} />

        {!posts && <TimelineSkeleton />}
        {posts?.length === 0 && <div className="p-8 text-center text-muted animate-fade-in">まだ投稿がありません</div>}
        {posts?.map((p: any, i: number) => (
          <PostCard key={p.repostId ? `rp-${p.repostId}` : p.id} post={p} onDelete={() => loadFirstPage()} index={i} />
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
      className={`flex-1 py-4 text-sm font-medium hover:bg-secondary/60 transition-colors relative ${active ? "text-primary" : "text-muted"}`}
    >
      {children}
      {active && <span className="animate-scale-in absolute bottom-0 left-1/2 -translate-x-1/2 w-14 h-1 accent-bg rounded-full" />}
    </button>
  );
}

function RightSidebar() {
  const [q, setQ] = useState("");
  const { data } = useSWR(q.length > 0 ? `/api/users/search?q=${encodeURIComponent(q)}` : null, fetcher);

  return (
    <aside className="right-rail hidden xl:block w-[360px] p-4 overflow-y-auto">
      <div className="card right-rail-card">
        <div className="font-bold mb-3 text-lg">おすすめユーザー</div>
        <input className="input" placeholder="ユーザーを検索" value={q} onChange={(e) => setQ(e.target.value)} />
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
      className={`flex-1 py-4 text-sm font-medium hover:bg-secondary/60 transition-colors relative ${active ? "text-primary" : "text-muted"}`}
    >
      {children}
      {active && <span className="animate-scale-in absolute bottom-0 left-1/2 -translate-x-1/2 w-14 h-1 accent-bg rounded-full" />}
    </button>
  );
}

function RightSidebar() {
  const [q, setQ] = useState("");
  const { data } = useSWR(q.length > 0 ? `/api/users/search?q=${encodeURIComponent(q)}` : null, fetcher);

  return (
    <aside className="right-rail hidden xl:block w-[360px] p-4 overflow-y-auto">
      <div className="card right-rail-card">
        <div className="font-bold mb-3 text-lg">おすすめユーザー</div>
        <input className="input" placeholder="ユーザーを検索" value={q} onChange={(e) => setQ(e.target.value)} />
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
