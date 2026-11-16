"use client";
import { useEffect, useRef, useState } from "react";
import useSWR from "swr";
import Link from "next/link";
import { useParams } from "next/navigation";
import { ArrowLeft, Hash } from "lucide-react";
import PostCard from "@/components/PostCard";
import { useScrollMemory } from "@/hooks/useScrollMemory";

const fetcher = (url: string) => fetch(url).then((r) => r.json());

export default function HashtagPage() {
  const params = useParams();
  const tag = decodeURIComponent((params?.tag as string) || "").replace(/^#/, "");
  const { data: posts, mutate } = useSWR(
    tag ? `/api/posts?scope=hashtag&tag=${encodeURIComponent(tag)}` : null,
    fetcher
  );
  const scrollRef = useRef<HTMLDivElement>(null);
  useScrollMemory(scrollRef, `hashtag-${tag}`, !!posts);

  // ハッシュタグのページング: 50 件ずつ「もっと見る」で追加する (複合カーソル)。
  const [extraPosts, setExtraPosts] = useState<any[]>([]);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(true);
  useEffect(() => {
    setExtraPosts([]);
    setHasMore(true);
  }, [tag]);
  useEffect(() => {
    if (posts) setHasMore(posts.length >= 50);
  }, [posts]);
  const allPosts = [...(Array.isArray(posts) ? posts : []), ...extraPosts];

  const loadMore = async () => {
    if (loadingMore || !hasMore) return;
    const last = allPosts[allPosts.length - 1];
    if (!last?.createdAt) return;
    setLoadingMore(true);
    try {
      const data = await fetcher(`/api/posts?scope=hashtag&tag=${encodeURIComponent(tag)}&cursor=${encodeURIComponent(last.createdAt)}&cursorId=${encodeURIComponent(last.id)}`);
      const list = Array.isArray(data) ? data : [];
      setExtraPosts((prev) => {
        const existing = new Set([...(Array.isArray(posts) ? posts : []), ...prev].map((p: any) => p.id));
        return [...prev, ...list.filter((p: any) => !existing.has(p.id))];
      });
      setHasMore(list.length >= 50);
    } finally {
      setLoadingMore(false);
    }
  };

  return (
    <div ref={scrollRef} className="flex-1 overflow-y-auto">
      <header className="sticky top-0 z-10 bg-primary/90 backdrop-blur border-b border-app p-3 flex items-center gap-3">
        <Link href="/explore" className="text-muted hover:text-primary shrink-0">
          <ArrowLeft size={18} />
        </Link>
        <div className="min-w-0">
          <div className="font-bold text-lg flex items-center gap-1 truncate">
            <Hash size={18} className="text-accent shrink-0" />
            {tag}
          </div>
          <div className="text-xs text-muted">
            {posts ? `${allPosts.length}件の投稿` : "読み込み中..."}
          </div>
        </div>
      </header>

      <div className="p-4 space-y-3">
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
        {posts?.length === 0 && (
          <div className="text-muted text-sm p-6 text-center">
            #{tag} を含む投稿はまだありません
          </div>
        )}
        {allPosts.map((p: any, i: number) => (
          <PostCard key={p.id} post={p} onDelete={() => mutate()} index={i} />
        ))}
        {posts && posts.length >= 50 && hasMore && (
          <button onClick={loadMore} disabled={loadingMore} className="w-full py-3 text-sm text-muted hover:text-primary disabled:opacity-50">
            {loadingMore ? "読み込み中…" : "もっと見る"}
          </button>
        )}
      </div>
    </div>
  );
}
