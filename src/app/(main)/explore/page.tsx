"use client";
import { useRef, useState } from "react";
import useSWR from "swr";
import Link from "next/link";
import PostCard from "@/components/PostCard";
import Avatar from "@/components/Avatar";
import { useScrollMemory } from "@/hooks/useScrollMemory";

const fetcher = (url: string) => fetch(url).then((r) => r.json());

export default function ExplorePage() {
  const [q, setQ] = useState("");
  const { data: users } = useSWR(q ? `/api/users/search?q=${encodeURIComponent(q)}` : null, fetcher);
  const { data: posts, mutate } = useSWR("/api/posts?scope=all", fetcher);
  const scrollRef = useRef<HTMLDivElement>(null);
  useScrollMemory(scrollRef, "explore", !!posts);

  return (
    <div ref={scrollRef} className="flex-1 overflow-y-auto p-4 space-y-4">
      <header className="font-bold text-xl">探索</header>
      <input className="input" placeholder="ユーザー名で検索..." value={q} onChange={(e) => setQ(e.target.value)} />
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
    </div>
  );
}
