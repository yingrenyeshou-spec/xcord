"use client";
import { useRef } from "react";
import useSWR from "swr";
import { Bookmark } from "lucide-react";
import PostCard from "@/components/PostCard";
import { useScrollMemory } from "@/hooks/useScrollMemory";

const fetcher = (url: string) => fetch(url).then((r) => r.json());

export default function BookmarksPage() {
  const { data: posts, mutate } = useSWR("/api/posts?scope=bookmarks", fetcher);
  const scrollRef = useRef<HTMLDivElement>(null);
  useScrollMemory(scrollRef, "bookmarks", !!posts);

  return (
    <div className="flex-1 overflow-hidden flex justify-center bg-primary min-w-0">
      <div ref={scrollRef} className="timeline-shell flex-1 overflow-y-auto min-w-0">
        <header className="sticky top-0 bg-primary/85 backdrop-blur border-b border-app z-10 px-4 py-3">
          <div className="font-bold text-xl">ブックマーク</div>
        </header>

        {!posts && (
          <div>
            {[0, 1, 2].map((i) => (
              <div key={i} className="border-b border-app px-4 py-3 flex gap-3 animate-fade-in" style={{ animationDelay: `${i * 60}ms` }}>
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
          <div className="p-10 text-center text-muted animate-fade-in">
            <Bookmark size={40} className="mx-auto mb-3 opacity-40" />
            <div className="font-bold text-primary mb-1">まだブックマークがありません</div>
            <div className="text-sm">投稿の「共有」の隣にあるブックマークアイコンをタップして、後で読みたい投稿を保存しましょう。</div>
          </div>
        )}

        {posts?.map((p: any, i: number) => (
          <PostCard key={p.id} post={p} onDelete={() => mutate()} index={i} />
        ))}
      </div>
    </div>
  );
}
