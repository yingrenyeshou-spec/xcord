"use client";
import { useEffect, useMemo, useState } from "react";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import useSWR from "swr";
import { ArrowLeft } from "lucide-react";
import { useSession } from "next-auth/react";
import PostCard from "@/components/PostCard";
import PostComposer from "@/components/PostComposer";
import { mentionsUser } from "@/lib/mentions";
import { getSocket } from "@/lib/socket";

const fetcher = (url: string) => fetch(url).then((r) => r.json());

// 投稿詳細 + スレッド(返信)表示ページ
export default function PostThreadPage() {
  const params = useParams();
  const router = useRouter();
  const searchParams = useSearchParams();
  const postId = params?.id as string;
  const { data: session } = useSession();
  const { data: post, mutate } = useSWR(postId ? `/api/posts/${postId}` : null, fetcher);
  // 返信の並び替え（B-44）。X と同じ3種：新しい順・古い順・話題の順。
  const [replySort, setReplySort] = useState<"latest" | "oldest" | "top">("oldest");
  // 返信の追加ページング（#5）。API は先頭ページに repliesNextCursor
  // (`ISO|id`) を返す。追加分は extraReplies に貯めて並び替えに混ぜる。
  const [extraReplies, setExtraReplies] = useState<any[]>([]);
  const [extraCursor, setExtraCursor] = useState<string | null | undefined>(undefined);
  const [loadingMoreReplies, setLoadingMoreReplies] = useState(false);
  useEffect(() => { setExtraReplies([]); setExtraCursor(undefined); }, [postId]);
  // 他の場所で投稿が削除・更新されたらこの詳細ページも即座に反映する
  // (ホームの post:new と同じ購読)。
  useEffect(() => {
    const s = getSocket();
    const onDeleted = (payload: any) => {
      const deletedId = typeof payload === "string" ? payload : payload?.postId;
      if (!deletedId) return;
      if (deletedId === postId) {
        router.push("/home");
        return;
      }
      setExtraReplies((prev) => prev.filter((x: any) => x.id !== deletedId));
      mutate();
    };
    const onUpdated = () => mutate();
    // 11:41 #2: 他人の新規返信をライブで届ける。サーバー側 (別班) が
    // 返信作成時に `post:reply` ({ post }、post は整形済み返信投稿で
    // parentId を含む) を配信する。表示中の投稿への返信のときだけ
    // SWR を再取得する (楽観的な prepend はしない)。
    const onReply = (payload: any) => {
      const reply = payload?.post;
      if (!reply?.parentId || reply.parentId !== postId) return;
      mutate();
      // 2026-11-20 19:41 #3: 101件目以降の返信は先頭ページ (100件) に入らないため
      // mutate() の再取得だけでは表示されない。ライブで届いた返信は extraReplies
      // へ追加する (allReplies の重複排除で、再取得後に先頭ページに入った分は
      // 二重表示にならない)。
      setExtraReplies((prev) => (prev.some((x: any) => x.id === reply.id) ? prev : [...prev, reply]));
    };
    // 11:41 #14: 公開範囲を狭められた投稿の即時反映 (ホームの
    // onVisibilityNarrowed と同じペイロード { postId, authorId }、
    // 同じ作者本人は除外する判定)。表示中の投稿なら再取得し、
    // 403 なら post.error 経由で「表示できません」表示へ切り替わる。
    // 返信・祖先のいずれかなら該当行を外して再取得する。
    const onVisibilityNarrowed = (payload: any) => {
      const narrowedId = payload?.postId;
      if (!narrowedId) return;
      if (payload?.authorId && payload.authorId === session?.user?.id) return;
      if (narrowedId !== postId) {
        setExtraReplies((prev) => prev.filter((x: any) => x.id !== narrowedId));
      }
      mutate();
    };
    s.on("post:deleted", onDeleted);
    s.on("post:updated", onUpdated);
    s.on("post:reply", onReply);
    s.on("post:visibility-narrowed", onVisibilityNarrowed);
    return () => {
      s.off("post:deleted", onDeleted);
      s.off("post:updated", onUpdated);
      s.off("post:reply", onReply);
      s.off("post:visibility-narrowed", onVisibilityNarrowed);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [postId, session?.user?.id]);
  const nextRepliesCursor = extraCursor === undefined ? (post?.repliesNextCursor ?? null) : extraCursor;
  const loadMoreReplies = async () => {
    if (!nextRepliesCursor || loadingMoreReplies) return;
    setLoadingMoreReplies(true);
    try {
      const [iso, id] = String(nextRepliesCursor).split("|");
      const data = await fetcher(`/api/posts/${postId}?repliesCursor=${encodeURIComponent(iso)}&repliesCursorId=${encodeURIComponent(id || "")}`);
      const seen = new Set([...(post?.replies || []), ...extraReplies].map((x: any) => x.id));
      const fresh = (data?.replies || []).filter((r: any) => !seen.has(r.id));
      setExtraReplies((prev) => [...prev, ...fresh]);
      setExtraCursor(data?.repliesNextCursor ?? null);
    } finally {
      setLoadingMoreReplies(false);
    }
  };
  // 2026-11-20 19:41 #3: 先頭ページと extraReplies の重複を除く
  // (ライブ追加分が再取得で先頭ページに入った場合)。
  const allReplies = useMemo(() => {
    const seen = new Set<string>();
    return [...(post?.replies || []), ...extraReplies].filter((r: any) => {
      if (seen.has(r.id)) return false;
      seen.add(r.id);
      return true;
    });
  }, [post?.replies, extraReplies]);
  const sortedReplies = useMemo(() => {
    const list = [...allReplies];
    const engagement = (r: any) => {
      const likes = (r.reactions || []).find((x: any) => x.emoji === "❤️")?.count || 0;
      return likes + (r._count?.reposts || 0) + (r._count?.replies || 0);
    };
    if (replySort === "latest") return list.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
    if (replySort === "top") {
      return list.sort((a, b) => {
        const d = engagement(b) - engagement(a);
        return d !== 0 ? d : new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
      });
    }
    return list.sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());
  }, [allReplies, replySort]);
  const autoFocusReply = searchParams?.get("reply") === "1";

  // 返信制限：メンション限定で自分がメンションされていない場合は返信欄を出さない。
  // 「フォロー中のアカウント」はサーバー側で判定するため、ここでは開いたまま失敗時にトーストを出す。
  const myUsername = (session?.user as any)?.username || "";
  const myId = session?.user?.id;
  const replyPolicy = post?.replyPolicy || "everyone";
  const canReply = !post || post.authorId === myId || replyPolicy === "everyone" || (replyPolicy === "mentioned" && myUsername !== "" && mentionsUser(post.content || "", myUsername));

  if (!post) {
    return (
      <div className="flex-1 overflow-y-auto">
        <header className="sticky top-0 bg-primary/90 backdrop-blur border-b border-app z-10 px-4 py-3 flex items-center gap-3">
          <button onClick={() => router.back()} className="icon-action text-muted hover:text-primary" style={{ "--hover-bg": "rgba(255,255,255,.08)" } as React.CSSProperties}>
            <ArrowLeft size={20} />
          </button>
          <span className="font-bold text-lg">投稿</span>
        </header>
        <div className="border-b border-app px-4 py-3 flex gap-3 animate-fade-in">
          <div className="w-10 h-10 rounded-full skeleton shrink-0" />
          <div className="flex-1 space-y-2 py-1">
            <div className="h-3 w-32 rounded skeleton" />
            <div className="h-3 w-full rounded skeleton" />
            <div className="h-3 w-2/3 rounded skeleton" />
          </div>
        </div>
      </div>
    );
  }
  // 11:41 #14: 403 (API は { error: "この投稿は表示できません" } を返す)
  // のときは「表示できません」と出す。404 は従来通り「投稿が見つかりません」。
  if (post.error) return <div className="p-8 text-muted animate-fade-in">{post.error === "この投稿は表示できません" ? "この投稿は表示できません" : "投稿が見つかりません"}</div>;

  // 返信の公開範囲は親投稿以下に限定する（親が followers/close/self のとき
  // 返信が全体公開にならないようにする）。親の visibility が取れない場合は public。
  const parentVisibility: "public" | "followers" | "close" | "self" =
    post.visibility === "followers" || post.visibility === "close" || post.visibility === "self" ? post.visibility : "public";

  return (
    <div className="flex-1 overflow-y-auto animate-slide-in-right">
      <header className="sticky top-0 bg-primary/90 backdrop-blur border-b border-app z-10 px-4 py-3 flex items-center gap-3">
        <button onClick={() => router.back()} className="icon-action text-muted hover:text-primary" style={{ "--hover-bg": "rgba(255,255,255,.08)" } as React.CSSProperties}>
          <ArrowLeft size={20} />
        </button>
        <span className="font-bold text-lg">投稿</span>
      </header>

      {post.ancestors?.length > 0 && (
        <section className="ancestor-thread-list" aria-label="返信元スレッド">
          {post.ancestors.map((a: any) => (
            <div key={a.id} className="ancestor-thread-item">
              <PostCard post={a} onDelete={() => mutate()} />
            </div>
          ))}
        </section>
      )}

      <PostCard post={post} onDelete={() => router.push("/home")} linkToThread={false} size="large" />

      {canReply ? (
      <div className="border-b border-app p-4">
        {/* 返信は PostComposer を返信モードで再利用する。公開範囲ピッカー
            （既定値＝親投稿の公開範囲、上限も親投稿まで）・alt 入力・
            attachmentMeta・GIF ピッカーをすべて備える。 */}
        <PostComposer
          parentId={postId}
          defaultVisibility={parentVisibility}
          maxVisibility={parentVisibility}
          onPosted={() => mutate()}
          compact
          autoFocus={autoFocusReply}
        />
      </div>
      ) : (
      <div className="border-b border-app p-4 text-sm text-muted">
        この投稿への返信は制限されています{replyPolicy === "following" ? "（投稿者がフォローしているアカウントのみ）" : "（メンションされたアカウントのみ）"}。
      </div>
      )}

      <section className="reply-scroll-section" aria-label="返信スレッド">
        {post.replies?.length > 0 && (
          <div className="flex items-center gap-1 px-4 pt-3 pb-1" role="tablist" aria-label="返信の並び替え">
            {(["oldest", "latest", "top"] as const).map((v) => (
              <button
                key={v}
                role="tab"
                aria-selected={replySort === v}
                onClick={() => setReplySort(v)}
                className={`text-xs px-2.5 py-1 rounded-full border ${replySort === v ? "accent-bg text-white border-transparent" : "border-app text-muted hover:text-primary"}`}
              >
                {v === "oldest" ? "古い順" : v === "latest" ? "新しい順" : "話題の順"}
              </button>
            ))}
          </div>
        )}
        {post.replies?.length === 0 && <div className="p-8 text-center text-muted animate-fade-in">まだ返信がありません</div>}
        {sortedReplies.length > 0 && (
          <div className="reply-scroll-list">
            {sortedReplies.map((r: any, i: number) => (
              <div key={r.id} className="reply-scroll-item">
                <PostCard post={r} onDelete={() => { setExtraReplies((prev) => prev.filter((x: any) => x.id !== r.id)); mutate(); }} index={i} />
              </div>
            ))}
          </div>
        )}
        {nextRepliesCursor && (
          <div className="p-4 text-center">
            <button onClick={loadMoreReplies} disabled={loadingMoreReplies} className="btn">
              {loadingMoreReplies ? "読み込み中..." : "もっと見る"}
            </button>
          </div>
        )}
      </section>
    </div>
  );
}
