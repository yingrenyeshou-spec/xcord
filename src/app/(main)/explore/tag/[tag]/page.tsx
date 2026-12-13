"use client";
import { useEffect, useRef, useState } from "react";
import useSWR from "swr";
import Link from "next/link";
import { useParams } from "next/navigation";
import { ArrowLeft, Hash } from "lucide-react";
import PostCard from "@/components/PostCard";
import { useScrollMemory } from "@/hooks/useScrollMemory";

// 2026-11-20 07:41 #20: !r.ok 時に throw する (エラーが空結果に見えて
// 無言の空白になるのを防ぐ。SWR の error で表示する)。
// 2026-11-28 日次 #13: data.error を通す (explore/page.tsx と同じ形)。
// 従来はステータスだけの文言で、不正タグの「使えない文字が含まれています」が出なかった。
const fetcher = async (url: string) => {
  const r = await fetch(url);
  if (!r.ok) {
    const data = await r.json().catch(() => ({}));
    throw new Error(data?.error || `読み込みに失敗しました (${r.status})`);
  }
  return r.json();
};

export default function HashtagPage() {
  const params = useParams();
  const tag = ((params?.tag as string) || "").replace(/^#/, "");
  // 2026-12-07 blitz C2 (2341 #9): 429 時に無限リトライしないよう
  // shouldRetryOnError: false を付ける (探索ページの検索キーと同じ方式)。
  const { data: posts, error: postsError, mutate } = useSWR(
    tag ? `/api/posts?scope=hashtag&tag=${encodeURIComponent(tag)}` : null,
    fetcher,
    { shouldRetryOnError: false }
  );
  // 2026-11-22 2341 #12: ハッシュタグ API は {items, hasMore, nextCursor, nextCursorId} を
  // 返す。旧形式 (配列) が返ってきた場合も読めるよう両対応する。
  const postItems: any[] = Array.isArray(posts) ? posts : (posts?.items ?? []);
  const postsHasMore = (posts as any)?.hasMore ?? postItems.length >= 50;
  const scrollRef = useRef<HTMLDivElement>(null);
  useScrollMemory(scrollRef, `hashtag-${tag}`, !!posts);

  // ハッシュタグのページング: 50 件ずつ「もっと見る」で追加する (複合カーソル)。
  const [extraPosts, setExtraPosts] = useState<any[]>([]);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(true);
  const [moreError, setMoreError] = useState(false);
  // 2026-11-29 連続スイープ 2341 #5: 「もっと見る」の世代ガード。タグ
  // 切替で世代を進め、飛行中の旧タグの応答は破棄する。
  const loadMoreSeqRef = useRef(0);
  // 2026-12-12 連続スイープ 2341 #35: サーバー返却の生カーソルを
  // 保持して使う (探索ページと同じ。表示末尾行からの再走査を防ぐ)。
  const cursorRef = useRef<{ cursor: string | null; cursorId: string | null } | null>(null);
  // 2026-12-09 連続スイープ 1541 #10: 読み切りフラグ。loadMore で hasMore
  // が false になった後、ページ1の再取得（mutate・フォーカス再検証）で
  // hasMore が true に戻らないよう、別 state で保持する。
  const exhaustedRef = useRef(false);
  useEffect(() => {
    setExtraPosts([]);
    setHasMore(true);
    // 2026-12-13 連続スイープ 0741 #39: タグ切替時に loadingMore を戻す。
    // 旧リクエストの finally は世代不一致で戻さないため、切替中に
    // loadMore 中だと「もっと見る」が固まっていた。
    setLoadingMore(false);
    setMoreError(false);
    exhaustedRef.current = false;
    loadMoreSeqRef.current++;
    cursorRef.current = null;
  }, [tag]);
  useEffect(() => {
    // 2026-12-09 連続スイープ 1541 #10: 読み切り後はページ1の再取得で
    // hasMore を true に戻さない（exhaustedRef が立っている間は false のまま）。
    if (posts) {
      setHasMore(exhaustedRef.current ? false : postsHasMore);
      // 2026-12-12 連続スイープ 2341 #35: 追加ページが無い間は
      // 1ページ目応答の生カーソルを保持する。
      if (extraPosts.length === 0 && !Array.isArray(posts)) {
        cursorRef.current = posts.nextCursor
          ? { cursor: posts.nextCursor, cursorId: posts.nextCursorId ?? null }
          : null;
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [posts, extraPosts.length]);
  // 2026-11-23 0341 #12: 削除後の再取得で先頭ページが詰まると、旧追加分の
  // 先頭が両方に残って二重表示になるため、描画時に id で dedup する
  // (探索「最新の投稿」と同じ方式)。
  const allPosts = [...postItems, ...extraPosts.filter((p: any) => !postItems.some((q: any) => q.id === p.id))];

  const loadMore = async () => {
    if (loadingMore || !hasMore) return;
    const last = allPosts[allPosts.length - 1];
    // 2026-12-12 連続スイープ 2341 #35: サーバー返却カーソルを優先。
    const cursor = cursorRef.current?.cursor ?? last?.createdAt;
    const cursorId = cursorRef.current?.cursorId ?? last?.id;
    if (!cursor) return;
    // 2026-11-29 連続スイープ 2341 #5: 世代を進め、応答時に世代が
    // 変わっていれば旧タグへの混入として破棄する。
    const seq = ++loadMoreSeqRef.current;
    setLoadingMore(true);
    setMoreError(false);
    try {
      const data = await fetcher(`/api/posts?scope=hashtag&tag=${encodeURIComponent(tag)}&cursor=${encodeURIComponent(cursor)}${cursorId ? `&cursorId=${encodeURIComponent(cursorId)}` : ""}`);
      if (seq !== loadMoreSeqRef.current) return;
      cursorRef.current =
        data && !Array.isArray(data) && data.hasMore && data.nextCursor
          ? { cursor: data.nextCursor, cursorId: data.nextCursorId ?? null }
          : null;
      const list = Array.isArray(data) ? data : (data?.items ?? []);
      setExtraPosts((prev) => {
        const existing = new Set([...postItems, ...prev].map((p: any) => p.id));
        return [...prev, ...list.filter((p: any) => !existing.has(p.id))];
      });
      setHasMore(data?.hasMore ?? list.length >= 50);
      // 2026-12-09 連続スイープ 1541 #10: 読み切ったら exhausted を立て、
      // ページ1の再取得で hasMore が復活しないようにする。
      if ((data?.hasMore ?? list.length >= 50) === false) exhaustedRef.current = true;
    } catch {
      if (seq === loadMoreSeqRef.current) setMoreError(true);
    } finally {
      if (seq === loadMoreSeqRef.current) setLoadingMore(false);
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
            {postsError
              ? "読み込みに失敗しました"
              : posts
                // 2026-11-29 連続スイープ 0741 #17: allPosts は読み込み済み分
                // のみで総件数ではないため、「もっと見る」で増える間は
                // 「表示中 N件」と出す。全部読み切ったら総件数として出す。
                ? hasMore
                  ? `表示中 ${allPosts.length}件`
                  : `${allPosts.length}件の投稿`
                : "読み込み中..."}
          </div>
        </div>
      </header>

      <div className="p-4 space-y-3">
        {postsError && (
          <div className="text-sm text-red-400 p-6 text-center">
            {postsError.message || "投稿の読み込みに失敗しました"} <button onClick={() => mutate()} className="underline">再試行</button>
          </div>
        )}
        {!posts && !postsError && (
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
        {posts && postItems.length === 0 && extraPosts.length === 0 && !hasMore && (
          <div className="text-muted text-sm p-6 text-center">
            #{tag} を含む投稿はまだありません
          </div>
        )}
        {allPosts.map((p: any, i: number) => (
          <PostCard key={p.id} post={p} onDelete={() => mutate()} index={i} />
        ))}
        {posts && hasMore && (
          <button onClick={loadMore} disabled={loadingMore} className="w-full py-3 text-sm text-muted hover:text-primary disabled:opacity-50">
            {loadingMore ? "読み込み中…" : "もっと見る"}
          </button>
        )}
        {moreError && <div className="text-sm text-red-400 text-center py-2">追加の読み込みに失敗しました</div>}
      </div>
    </div>
  );
}
