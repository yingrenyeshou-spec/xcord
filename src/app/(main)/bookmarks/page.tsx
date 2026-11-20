"use client";
import { useEffect, useRef, useState } from "react";
import useSWR from "swr";
import { Bookmark, FolderPlus, Search } from "lucide-react";
import PostCard from "@/components/PostCard";
import { useScrollMemory } from "@/hooks/useScrollMemory";

const fetcher = (url: string) => fetch(url).then((r) => r.json());

// P1-13: ブックマークの検索 + フォルダ/コレクション (最小構成)。
// - 検索: 本文の部分一致 (q)。入力は 400ms デバウンスしてから再取得する。
// - フォルダ: チップで絞り込み。各投稿の下のセレクトでフォルダ移動できる。
//   新しいフォルダは「+ 新しいフォルダ」から名前を付けて作る (空フォルダは作らず、
//   名前を付けたフォルダは次の移動先の選択肢に出る。実際にフォルダができるのは
//   ブックマークを 1 件以上入れたとき)。
export default function BookmarksPage() {
  const [folder, setFolder] = useState("all");
  const [q, setQ] = useState("");
  const [debouncedQ, setDebouncedQ] = useState("");
  const [newFolderName, setNewFolderName] = useState("");
  const [showNewFolder, setShowNewFolder] = useState(false);
  const [extraFolders, setExtraFolders] = useState<string[]>([]);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const t = window.setTimeout(() => setDebouncedQ(q.trim()), 400);
    return () => window.clearTimeout(t);
  }, [q]);

  const key = `/api/posts?scope=bookmarks&folder=${encodeURIComponent(folder)}${debouncedQ ? `&q=${encodeURIComponent(debouncedQ)}` : ""}`;
  const { data: posts, mutate } = useSWR(key, fetcher);
  const { data: folders, mutate: mutateFolders } = useSWR("/api/bookmarks/folders", fetcher);
  useScrollMemory(scrollRef, "bookmarks", !!posts);

  // ブックマークのページング: 50 件ずつ「もっと見る」で追加する
  // (カーソルはブックマーク自体の bookmarkCreatedAt / bookmarkId)。
  const [extraPosts, setExtraPosts] = useState<any[]>([]);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(true);
  useEffect(() => {
    setExtraPosts([]);
    setHasMore(true);
  }, [folder, debouncedQ]);
  useEffect(() => {
    if (posts) setHasMore(posts.length >= 50);
  }, [posts]);

  const loadMore = async () => {
    if (loadingMore || !hasMore) return;
    const all = [...(posts || []), ...extraPosts];
    const last = all[all.length - 1];
    if (!last) return;
    const cursor = last.bookmarkCreatedAt || last.createdAt;
    const cursorId = last.bookmarkId || last.id;
    if (!cursor) return;
    setLoadingMore(true);
    try {
      const data = await fetcher(`${key}&cursor=${encodeURIComponent(cursor)}${cursorId ? `&cursorId=${encodeURIComponent(cursorId)}` : ""}`);
      const list = Array.isArray(data) ? data : [];
      setExtraPosts((prev) => {
        const existing = new Set([...(posts || []), ...prev].map((p: any) => p.id));
        return [...prev, ...list.filter((p: any) => !existing.has(p.id))];
      });
      setHasMore(list.length >= 50);
    } finally {
      setLoadingMore(false);
    }
  };

  const folderNames: string[] = [
    ...(folders || []).map((f: any) => f.folder as string),
    ...extraFolders,
  ].filter((v, i, a) => a.indexOf(v) === i);
  const folderLabel = (f: string) => (f === "default" ? "未分類" : f);

  const moveToFolder = async (postId: string, target: string) => {
    const res = await fetch(`/api/posts/${postId}/bookmark`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ folder: target }),
    });
    if (res.ok) {
      await mutate();
      await mutateFolders();
    }
  };

  const createFolder = () => {
    const name = newFolderName.trim().slice(0, 30);
    if (!name) return;
    setExtraFolders((prev) => (prev.includes(name) ? prev : [...prev, name]));
    setFolder(name);
    setNewFolderName("");
    setShowNewFolder(false);
  };

  return (
    <div className="flex-1 overflow-hidden flex justify-center bg-primary min-w-0">
      <div ref={scrollRef} className="timeline-shell flex-1 overflow-y-auto min-w-0">
        <header className="sticky top-0 bg-primary/85 backdrop-blur border-b border-app z-10 px-4 py-3">
          <div className="font-bold text-xl">ブックマーク</div>
          <div className="mt-2 flex items-center gap-2 rounded-full bg-tertiary px-3 py-1.5">
            <Search size={15} className="text-muted shrink-0" />
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="ブックマーク内を検索"
              className="bg-transparent outline-none text-sm flex-1 min-w-0"
            />
            {q && (
              <button onClick={() => setQ("")} className="text-xs text-muted hover:text-primary shrink-0">クリア</button>
            )}
          </div>
          <div className="mt-2 flex gap-1.5 flex-wrap items-center">
            <button
              onClick={() => setFolder("all")}
              className={`text-xs px-2.5 py-1 rounded-full border transition-colors ${folder === "all" ? "accent-bg text-white border-transparent" : "border-app text-muted hover:bg-tertiary"}`}
            >
              すべて
            </button>
            {folderNames.map((f) => (
              <button
                key={f}
                onClick={() => setFolder(f)}
                className={`text-xs px-2.5 py-1 rounded-full border transition-colors ${folder === f ? "accent-bg text-white border-transparent" : "border-app text-muted hover:bg-tertiary"}`}
              >
                {folderLabel(f)} ({(folders || []).find((x: any) => x.folder === f)?.count ?? 0})
              </button>
            ))}
            {showNewFolder ? (
              <span className="flex items-center gap-1">
                <input
                  value={newFolderName}
                  onChange={(e) => setNewFolderName(e.target.value.slice(0, 30))}
                  onKeyDown={(e) => { if (e.key === "Enter") createFolder(); }}
                  placeholder="フォルダ名"
                  autoFocus
                  className="w-28 bg-tertiary rounded-full px-2.5 py-1 text-xs outline-none"
                />
                <button onClick={createFolder} className="text-xs px-2 py-1 rounded-full accent-bg text-white">作成</button>
                <button onClick={() => { setShowNewFolder(false); setNewFolderName(""); }} className="text-xs text-muted px-1">✕</button>
              </span>
            ) : (
              <button
                onClick={() => setShowNewFolder(true)}
                className="text-xs px-2.5 py-1 rounded-full border border-dashed border-app text-muted hover:bg-tertiary inline-flex items-center gap-1"
              >
                <FolderPlus size={12} /> 新しいフォルダ
              </button>
            )}
          </div>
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

        {[...(posts || []), ...extraPosts].map((p: any, i: number) => (
          <div key={p.id}>
            <PostCard
              post={p}
              onDelete={() => mutate()}
              // 11:41 #13: ブックマーク解除時に一覧から外す (追加ページ分も)。
              onBookmarkChange={(next, target) => {
                if (!next) {
                  setExtraPosts((prev) => prev.filter((x: any) => x.id !== target.id));
                  mutate();
                }
              }}
              index={i}
            />
            <div className="flex items-center gap-2 px-4 pb-3 -mt-1 text-xs text-muted">
              <span className="shrink-0">フォルダ:</span>
              <select
                value={p.bookmarkFolder || "default"}
                onChange={(e) => moveToFolder(p.id, e.target.value)}
                className="bg-tertiary rounded-full px-2 py-1 text-xs outline-none"
                aria-label="ブックマークのフォルダ"
              >
                <option value="default">未分類</option>
                {folderNames.filter((f) => f !== "default").map((f) => (
                  <option key={f} value={f}>{f}</option>
                ))}
              </select>
            </div>
          </div>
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
