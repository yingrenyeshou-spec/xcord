"use client";
import { useRef, useState } from "react";
import useSWR from "swr";
import Link from "next/link";
import PostCard from "@/components/PostCard";
import Avatar from "@/components/Avatar";
import UserBadge from "@/components/UserBadge";
import { useScrollMemory } from "@/hooks/useScrollMemory";
import { Hash, TrendingUp } from "lucide-react";

const fetcher = (url: string) => fetch(url).then((r) => r.json());

export default function ExplorePage() {
  const [q, setQ] = useState("");
  const { data: users } = useSWR(q ? `/api/users/search?q=${encodeURIComponent(q)}` : null, fetcher);
  const { data: searchPosts, mutate: mutateSearchPosts } = useSWR(
    q ? `/api/posts?scope=search&q=${encodeURIComponent(q)}` : null,
    fetcher
  );
  const { data: posts, mutate } = useSWR(!q ? "/api/posts?scope=all" : null, fetcher);
  const { data: suggested, mutate: mutateSuggested } = useSWR(!q ? "/api/users/suggested?limit=5" : null, fetcher);
  const { data: trendingData } = useSWR(!q ? "/api/trending/hashtags?limit=8" : null, fetcher);
  const trending = trendingData?.trending || [];
  const scrollRef = useRef<HTMLDivElement>(null);
  useScrollMemory(scrollRef, "explore", !!posts);

  const follow = async (username: string) => {
    const res = await fetch(`/api/users/${username}/follow`, { method: "POST" });
    if (res.ok) mutateSuggested();
  };

  return (
    <div ref={scrollRef} className="flex-1 overflow-y-auto">
      <header className="sticky top-0 z-10 bg-primary/85 backdrop-blur border-b border-app px-4 pt-3 pb-3 space-y-3">
        <div className="font-bold text-xl">探索</div>
        <input className="input" placeholder="ユーザー名・投稿を検索..." value={q} onChange={(e) => setQ(e.target.value)} />
      </header>

      <div className="p-4 space-y-4">
      {q && users && (
        <div className="card modal-panel">
          <div className="font-bold mb-2">ユーザー</div>
          {users.length === 0 ? (
            <div className="text-muted text-sm">見つかりませんでした</div>
          ) : (
            users.map((u: any, i: number) => (
              <Link key={u.id} href={`/profile/${u.username}`} className="flex items-center gap-2 p-2 rounded hover:bg-tertiary transition-colors animate-fade-up" style={{ animationDelay: `${i * 30}ms` }}>
                <Avatar src={u.avatarUrl} name={u.displayName} size={36} />
                <div>
                  <div>{u.displayName}</div>
                  <div className="text-muted text-xs">@{u.username}</div>
                </div>
              </Link>
            ))
          )}
        </div>
      )}

      {q && (
        <div>
          <div className="font-bold mb-2">ツイート</div>
          {!searchPosts && (
            <div className="space-y-3">
              {[0, 1].map((i) => (
                <div key={i} className="flex gap-3">
                  <div className="w-10 h-10 rounded-full skeleton shrink-0" />
                  <div className="flex-1 space-y-2 py-1">
                    <div className="h-3 w-32 rounded skeleton" />
                    <div className="h-3 w-full rounded skeleton" />
                  </div>
                </div>
              ))}
            </div>
          )}
          {searchPosts?.length === 0 && <div className="text-muted text-sm p-2">一致する投稿は見つかりませんでした</div>}
          {searchPosts?.map((p: any, i: number) => <PostCard key={p.id} post={p} onDelete={() => mutateSearchPosts()} index={i} />)}
        </div>
      )}

      {!q && trending.length > 0 && (
        <div className="card modal-panel">
          <div className="font-bold mb-2 flex items-center gap-1.5">
            <TrendingUp size={16} className="text-accent" /> トレンド
          </div>
          <div className="space-y-0.5">
            {trending.map((t: any, i: number) => (
              <Link
                key={t.tag}
                href={`/explore/tag/${encodeURIComponent(t.tag)}`}
                className="flex items-center gap-3 p-2 rounded hover:bg-tertiary transition-colors animate-fade-up"
                style={{ animationDelay: `${i * 30}ms` }}
              >
                <div className="text-muted text-sm w-4 shrink-0 text-right">{i + 1}</div>
                <div className="min-w-0 flex-1">
                  <div className="font-medium truncate flex items-center gap-0.5">
                    <Hash size={13} className="text-accent shrink-0" />
                    {t.tag}
                  </div>
                  <div className="text-muted text-xs">{t.postCount}件の投稿</div>
                </div>
              </Link>
            ))}
          </div>
        </div>
      )}

      {!q && suggested && suggested.length > 0 && (
        <div className="card modal-panel">
          <div className="font-bold mb-2">おすすめユーザー</div>
          <div className="space-y-1">
            {suggested.map((u: any, i: number) => (
              <div key={u.id} className="flex items-center gap-2 p-2 rounded hover:bg-tertiary transition-colors animate-fade-up" style={{ animationDelay: `${i * 30}ms` }}>
                <Link href={`/profile/${u.username}`} className="flex items-center gap-2 min-w-0 flex-1">
                  <Avatar src={u.avatarUrl} name={u.displayName} size={36} />
                  <div className="min-w-0">
                    <div className="truncate inline-flex items-center gap-1">
                      {u.displayName}
                      <UserBadge isPrivate={u.isPrivate} isVerified={u.isVerified} isAdmin={u.isAdmin} size={13} />
                    </div>
                    <div className="text-muted text-xs truncate">@{u.username}</div>
                  </div>
                </Link>
                <button onClick={() => follow(u.username)} className="btn-ghost border border-app text-xs shrink-0">フォロー</button>
              </div>
            ))}
          </div>
        </div>
      )}

      {!q && (
        <div>
          <div className="font-bold mb-2">最新の投稿</div>
          {!posts && (
            <div className="space-y-3">
              {[0, 1, 2].map((i) => (
                <div key={i} className="flex gap-3">
                  <div className="w-10 h-10 rounded-full skeleton shrink-0" />
                  <div className="flex-1 space-y-2 py-1">
                    <div className="h-3 w-32 rounded skeleton" />
                    <div className="h-3 w-full rounded skeleton" />
                  </div>
                </div>
              ))}
            </div>
          )}
          {posts?.map((p: any, i: number) => <PostCard key={p.id} post={p} onDelete={() => mutate()} index={i} />)}
        </div>
      )}
      </div>
    </div>
  );
}
