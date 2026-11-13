"use client";
import { useEffect, useMemo, useState } from "react";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import useSWR from "swr";
import { ArrowLeft, Send } from "lucide-react";
import { useSession } from "next-auth/react";
import PostCard from "@/components/PostCard";
import MentionInput from "@/components/MentionInput";
import ImageUploadButton from "@/components/ImageUploadButton";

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
  const allReplies = useMemo(() => [...(post?.replies || []), ...extraReplies], [post?.replies, extraReplies]);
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
  const [reply, setReply] = useState("");
  const autoFocusReply = searchParams?.get("reply") === "1";
  const [images, setImages] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);

  const submitReply = async () => {
    if ((!reply.trim() && images.length === 0) || loading) return;
    setLoading(true);
    const res = await fetch("/api/posts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: reply, images, parentId: postId }),
    });
    const data = await res.json();
    setLoading(false);
    if (res.ok) {
      setReply(""); setImages([]);
      mutate();
    } else {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: (data as any)?.error || "返信できませんでした。", kind: "discord" } }));
    }
  };

  // 返信制限：メンション限定で自分がメンションされていない場合は返信欄を出さない。
  // 「フォロー中のアカウント」はサーバー側で判定するため、ここでは開いたまま失敗時にトーストを出す。
  const myUsername = (session?.user as any)?.username || "";
  const myId = session?.user?.id;
  const replyPolicy = post?.replyPolicy || "everyone";
  const canReply = !post || post.authorId === myId || replyPolicy === "everyone" || (replyPolicy === "mentioned" && myUsername !== "" && (post.content || "").toLowerCase().includes(`@${myUsername.toLowerCase()}`));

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
  if (post.error) return <div className="p-8 text-muted animate-fade-in">投稿が見つかりません</div>;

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
              <PostCard post={a} />
            </div>
          ))}
        </section>
      )}

      <PostCard post={post} onDelete={() => router.push("/home")} linkToThread={false} size="large" />

      {canReply ? (
      <div className="border-b border-app p-4">
        <MentionInput
          multiline
          rows={3}
          className="input min-h-[70px] resize-none"
          placeholder={`@${post.author.username} に返信`}
          value={reply}
          onChange={setReply}
          maxLength={500}
          autoFocus={autoFocusReply}
          onSubmit={submitReply}
        />
        <div className="mt-2"><ImageUploadButton images={images} setImages={setImages} /></div>
        <div className="flex items-center justify-between mt-2">
          <span className="text-xs text-muted">{reply.length}/500</span>
          <button onClick={submitReply} disabled={loading || (!reply.trim() && images.length === 0)} className="btn flex items-center gap-1">
            <Send size={14} /> 返信
          </button>
        </div>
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
                <PostCard post={r} onDelete={() => mutate()} index={i} />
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
