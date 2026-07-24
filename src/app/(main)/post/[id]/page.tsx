"use client";
import { useState } from "react";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import useSWR from "swr";
import { ArrowLeft, Send } from "lucide-react";
import { useSession } from "next-auth/react";
import PostCard from "@/components/PostCard";
import MentionInput from "@/components/MentionInput";
import ImageUploadButton from "@/components/ImageUploadButton";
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
      getSocket().emit("post:new", data);
      if (post?.author?.id) {
        getSocket().emit("notify", { to: post.author.id, notification: { type: "comment", postId: data.id } });
      }
    }
  };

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

      <section className="reply-scroll-section" aria-label="返信スレッド">
        {post.replies?.length === 0 && <div className="p-8 text-center text-muted animate-fade-in">まだ返信がありません</div>}
        {post.replies?.length > 0 && (
          <div className="reply-scroll-list">
            {post.replies.map((r: any, i: number) => (
              <div key={r.id} className="reply-scroll-item">
                <PostCard post={r} onDelete={() => mutate()} index={i} />
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
