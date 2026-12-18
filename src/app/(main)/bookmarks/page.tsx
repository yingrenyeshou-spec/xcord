"use client";
import { useEffect, useRef, useState } from "react";
import useSWR from "swr";
import { Bookmark, FolderPlus, Search } from "lucide-react";
import ExperiencePageHeader from "@/components/ExperiencePageHeader";
import PostCard from "@/components/PostCard";
import { useScrollMemory } from "@/hooks/useScrollMemory";
import { getSocket } from "@/lib/socket";

// 2026-11-23 0341 #2: !r.ok 時に throw し、SWR の error でエラー表示を出す
// (従来は { error } が posts になり、配列スプレッドで白画面クラッシュした)。
const fetcher = async (url: string) => {
  const r = await fetch(url);
  if (!r.ok) {
    const err: any = new Error(`読み込みに失敗しました (${r.status})`);
    err.status = r.status;
    throw err;
  }
  return r.json();
};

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
  const { data: bookmarksData, error: bookmarksError, mutate } = useSWR(key, fetcher);
  // 2026-11-23 0341 #6: ブックマーク一覧は { posts, hasMore, nextCursor,
  // nextCursorId } を返す (サーバー駆動の hasMore)。旧形式の配列も両対応する。
  const posts: any[] | undefined = Array.isArray(bookmarksData) ? bookmarksData : bookmarksData?.posts;
  const serverHasMore: boolean | undefined = Array.isArray(bookmarksData) ? undefined : bookmarksData?.hasMore;
  // 2026-12-15 連続スイープ 0741 #19: フォルダ一覧の取得失敗を
  // 無言にしない (error を読んで表示＋再試行。429 で無限リトライ
  // しないよう shouldRetryOnError: false)。
  const { data: folders, error: foldersError, mutate: mutateFolders } = useSWR("/api/bookmarks/folders", fetcher, { shouldRetryOnError: false });
  useScrollMemory(scrollRef, "bookmarks", !!posts);

  // 2026-11-23 19:41 #7: 他所での削除・編集をライブ反映する (プロフィールと
  // 同じ購読。従来はソケット購読が無く、別タブで削除された投稿が残り続けた)。
  useEffect(() => {
    const s = getSocket();
    const onDeleted = (payload: any) => {
      const deletedId = typeof payload === "string" ? payload : payload?.postId;
      if (!deletedId) return;
      setExtraPosts((prev) => prev.filter((p: any) => p.id !== deletedId));
      mutate();
    };
    const onUpdated = () => {
      mutate();
    };
    s.on("post:deleted", onDeleted);
    s.on("post:updated", onUpdated);
    return () => {
      s.off("post:deleted", onDeleted);
      s.off("post:updated", onUpdated);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ブックマークのページング: 50 件ずつ「もっと見る」で追加する
  // (カーソルはブックマーク自体の bookmarkCreatedAt / bookmarkId)。
  const [extraPosts, setExtraPosts] = useState<any[]>([]);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(true);
  // 2026-12-12 連続スイープ 2341 #41: loadMore の世代ガード。
  // フォルダ/検索条件の変更で世代を進め、旧条件の応答は破棄する。
  const loadMoreSeqRef = useRef(0);
  // 2026-12-12 連続スイープ 2341 #35: サーバー返却の生カーソルを
  // 保持して使う (表示末尾行からの再走査を防ぐ)。
  const cursorRef = useRef<{ cursor: string | null; cursorId: string | null } | null>(null);
  // 読み切りフラグ (探索ページと同じ)。loadMore で hasMore が false に
  // なった後、1ページ目の再取得や追加分 state の変化で復活させない。
  const exhaustedRef = useRef(false);
  useEffect(() => {
    setExtraPosts([]);
    setHasMore(true);
    loadMoreSeqRef.current++;
    cursorRef.current = null;
    exhaustedRef.current = false;
    setLoadingMore(false);
  }, [folder, debouncedQ]);
  useEffect(() => {
    if (posts) {
      setHasMore(exhaustedRef.current ? false : serverHasMore ?? posts.length >= 50);
      // 2026-12-12 連続スイープ 2341 #35: 追加ページが無い間は
      // 1ページ目応答の生カーソルを保持する。
      if (extraPosts.length === 0 && bookmarksData && !Array.isArray(bookmarksData)) {
        cursorRef.current = bookmarksData.nextCursor
          ? { cursor: bookmarksData.nextCursor, cursorId: bookmarksData.nextCursorId ?? null }
          : null;
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [posts, serverHasMore, extraPosts.length]);

  const loadMore = async () => {
    if (loadingMore || !hasMore) return;
    const all = [...(posts || []), ...extraPosts];
    const last = all[all.length - 1];
    // 2026-12-12 連続スイープ 2341 #35: サーバー返却カーソルを優先し、
    // 無い場合だけ表示末尾行 (ブックマーク日時/id) にフォールバック。
    const cursor = cursorRef.current?.cursor ?? last?.bookmarkCreatedAt ?? last?.createdAt;
    const cursorId = cursorRef.current?.cursorId ?? last?.bookmarkId ?? last?.id;
    if (!cursor) return;
    // 2026-12-12 連続スイープ 2341 #41: 世代を進め、応答時に世代が
    // 変わっていれば旧条件への混入として破棄する。
    const seq = ++loadMoreSeqRef.current;
    setLoadingMore(true);
    try {
      const data = await fetcher(`${key}&cursor=${encodeURIComponent(cursor)}${cursorId ? `&cursorId=${encodeURIComponent(cursorId)}` : ""}`);
      if (seq !== loadMoreSeqRef.current) return;
      cursorRef.current =
        data && !Array.isArray(data) && data.hasMore && data.nextCursor
          ? { cursor: data.nextCursor, cursorId: data.nextCursorId ?? null }
          : null;
      const list = Array.isArray(data) ? data : (data?.posts ?? []);
      setExtraPosts((prev) => {
        const existing = new Set([...(posts || []), ...prev].map((p: any) => p.id));
        return [...prev, ...list.filter((p: any) => !existing.has(p.id))];
      });
      const nextHasMore = !Array.isArray(data) && typeof data?.hasMore === "boolean" ? data.hasMore : list.length >= 50;
      setHasMore(nextHasMore);
      if (!nextHasMore) exhaustedRef.current = true;
    } catch {
      if (seq === loadMoreSeqRef.current) {
        window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "続きのブックマークを読み込めませんでした", kind: "discord" } }));
      }
    } finally {
      if (seq === loadMoreSeqRef.current) setLoadingMore(false);
    }
  };

  const folderNames: string[] = [
    ...(folders || []).map((f: any) => f.folder as string),
    ...extraFolders,
    // 2026-12-15 連続スイープ 0741 #19: フォルダ一覧取得失敗中でも
    // 現在絞り込み中のフォルダのチップだけは残す (消えると絞り込み
    // 中であること自体が見えなくなる)。
    ...(folder !== "all" ? [folder] : []),
  ].filter((v, i, a) => a.indexOf(v) === i);
  const folderLabel = (f: string) => (f === "default" ? "未分類" : f);

  // 2026-12-13 連続スイープ 1541 #71: 投稿単位の busy。連打で同じ投稿の
  // 移動が競合しないよう、送信中はその行のセレクトを無効化する。
  const [movingPostIds, setMovingPostIds] = useState<Set<string>>(new Set());
  const moveToFolder = async (postId: string, target: string) => {
    if (movingPostIds.has(postId)) return;
    setMovingPostIds((prev) => new Set(prev).add(postId));
    // 2026-11-23 1141 #16: 失敗時に無言だったため alert を出し、mutate() で
    // 表示を戻す (セレクトは SWR データ制御のため、失敗しても表示が戻らなかった)。
    let res: Response | null = null;
    try {
      res = await fetch(`/api/posts/${postId}/bookmark`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ folder: target }),
      });
    } catch {
      res = null;
    }
    try {
      if (res?.ok) {
        const data = await res.json().catch(() => ({}));
        // 2026-12-13 連続スイープ 2341 #44: 別タブで解除済みだと
        // API は 200 で { bookmarked: false } を返す。従来は成功扱いで
        // 移動先フォルダ表示のまま残っていたため、一覧から外す。
        if (data?.bookmarked === false) {
          setExtraPosts((prev) => prev.filter((p: any) => p.id !== postId));
          await mutate();
          await mutateFolders();
          return;
        }
        // 2026-12-13 連続スイープ 1541 #71: 追加ページ分 (extraPosts) にも
        // 移動を反映する。従来は1ページ目だけ再取得するため、追加分の
        // セレクト表示が古いまま・絞り込み中フォルダから外れても残っていた。
        // 2026-12-15 連続スイープ 0741 #17: 応答の実フォルダを正とする。
        const actualFolder = typeof data?.folder === "string" ? data.folder : target;
        setExtraPosts((prev) =>
          folder !== "all" && actualFolder !== folder
            ? prev.filter((p: any) => p.id !== postId)
            : prev.map((p: any) => (p.id === postId ? { ...p, bookmarkFolder: actualFolder } : p))
        );
        await mutate();
        await mutateFolders();
      } else {
        const data = await res?.json().catch(() => ({}));
        alert(data?.error || "フォルダの移動に失敗しました");
        await mutate();
      }
    } finally {
      setMovingPostIds((prev) => {
        const next = new Set(prev);
        next.delete(postId);
        return next;
      });
    }
  };

  const createFolder = () => {
    const name = newFolderName.trim().slice(0, 30);
    if (!name) return;
    // 2026-12-12 連続スイープ 1541 #9: "all" は「すべて」表示の予約名
    // (サーバーも拒否する)。作れてしまうとそのフォルダだけ表示できない。
    if (name.toLowerCase() === "all") {
      alert("「all」というフォルダ名は使用できません");
      return;
    }
    // 2026-12-13 連続スイープ 0741 #37: "default" は「未分類」の予約名。
    if (name.toLowerCase() === "default") {
      alert("「default」というフォルダ名は使用できません");
      return;
    }
    setExtraFolders((prev) => (prev.includes(name) ? prev : [...prev, name]));
    setFolder(name);
    setNewFolderName("");
    setShowNewFolder(false);
  };

  return (
    <div className="flex-1 overflow-hidden flex justify-center bg-primary min-w-0">
      <div ref={scrollRef} className="timeline-shell flex-1 overflow-y-auto min-w-0">
        <ExperiencePageHeader
          compact
          eyebrow="SAVED FOR LATER"
          title="ブックマーク"
          description="あとで読みたい投稿をまとめて整理。"
          icon={<Bookmark size={19} />}
        />
        <header className="sticky top-0 bg-primary/85 backdrop-blur border-b border-app z-10 px-4 py-3">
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
                {folderLabel(f)}{(folders || []).find((x: any) => x.folder === f) ? ` (${(folders || []).find((x: any) => x.folder === f)?.count ?? 0})` : ""}
              </button>
            ))}
            {showNewFolder ? (
              <span className="flex items-center gap-1">
                <input
                  value={newFolderName}
                  onChange={(e) => setNewFolderName(e.target.value.slice(0, 30))}
                  onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) createFolder(); }}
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
          {foldersError && (
            <div className="mt-2 flex items-center gap-2 text-xs text-muted">
              <span>フォルダ一覧を読み込めませんでした</span>
              <button onClick={() => mutateFolders()} className="px-2 py-0.5 rounded-full border border-app hover:bg-tertiary">再試行</button>
            </div>
          )}
        </header>

        {bookmarksError && (
          <div className="p-8 text-center text-muted animate-fade-in">
            <p>ブックマークを読み込めませんでした</p>
            <button onClick={() => mutate()} className="btn mt-4">再試行</button>
          </div>
        )}

        {!posts && !bookmarksError && (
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

        {posts?.length === 0 && extraPosts.length === 0 && !hasMore && (
          <div className="p-10 text-center text-muted animate-fade-in">
            <Bookmark size={40} className="mx-auto mb-3 opacity-40" />
            <div className="font-bold text-primary mb-1">
              {folder === "all" && !debouncedQ ? "まだブックマークがありません" : "この条件に一致するブックマークがありません"}
            </div>
          </div>
        )}

        {/* 2026-12-13 連続スイープ 0741 #38: 再取得で先頭ページが詰まると
            追加ページ分と重なるため、描画時に id で dedup する
            (ハッシュタグページと同じ方式)。 */}
        {[...(posts || []), ...extraPosts.filter((p: any) => !(posts || []).some((q: any) => q.id === p.id))].map((p: any, i: number) => (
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
                // 2026-12-15 連続スイープ 0741 #19: フォルダ一覧取得
                // 失敗中は移動先が欠けたまま操作させない。
                disabled={movingPostIds.has(p.id) || !!foldersError}
                onChange={(e) => moveToFolder(p.id, e.target.value)}
                className="bg-tertiary rounded-full px-2 py-1 text-xs outline-none"
                aria-label="ブックマークのフォルダ"
              >
                <option value="default">未分類</option>
                {/* 2026-12-15 連続スイープ 0741 #19: 現在のフォルダが
                    一覧に無い (取得失敗等) 場合も option を保証する
                    (無いと表示が未分類に化ける)。 */}
                {p.bookmarkFolder && p.bookmarkFolder !== "default" && !folderNames.includes(p.bookmarkFolder) && (
                  <option value={p.bookmarkFolder}>{p.bookmarkFolder}</option>
                )}
                {folderNames.filter((f) => f !== "default").map((f) => (
                  <option key={f} value={f}>{f}</option>
                ))}
              </select>
            </div>
          </div>
        ))}
        {posts && hasMore && (
          <button onClick={loadMore} disabled={loadingMore} className="w-full py-3 text-sm text-muted hover:text-primary disabled:opacity-50">
            {loadingMore ? "読み込み中…" : "もっと見る"}
          </button>
        )}
      </div>
    </div>
  );
}
