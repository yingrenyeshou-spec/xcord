"use client";
import useSWR from "swr";
import Link from "next/link";
import { MessageCircle, Repeat2, Heart, Megaphone, Sparkles } from "lucide-react";
import Avatar from "./Avatar";
import UserBadge from "./UserBadge";
import { timeAgo, formatCount } from "@/lib/utils";
import { normalizeHandle } from "@/lib/displayName";
import { isAllowedPostImageUrl } from "@/lib/imagekitUrl";

const fetcher = (url: string) => fetch(url).then((r) => r.json());

// DM・サーバーのチャンネルに貼られた投稿リンクを、Xの引用カードのように埋め込み表示する。
// カード自体がLinkなので、クリックすると新しいタブを開かずそのまま投稿へ遷移する。
export default function PostEmbed({ postId }: { postId: string }) {
  const { data } = useSWR(`/api/posts/${postId}/preview`, fetcher);

  if (!data) {
    return <div className="mt-1.5 max-w-sm rounded-lg border border-app bg-secondary/40 p-3 text-sm text-muted animate-pulse">投稿を読み込み中...</div>;
  }
  if (data.error) {
    return <div className="mt-1.5 max-w-sm rounded-lg border border-app bg-secondary/40 p-3 text-sm text-muted">この投稿は表示できません</div>;
  }

  // B1以前の任意ホスト画像付き投稿は、プレビューAPIがDB値を素で返すため
  // 描画側で allowlist を通す (タイムラインの PostImages と同じ方針)。
  // 許可外は画像なしでカードだけ出す。
  const image =
    (data.images || []).find(isAllowedPostImageUrl) ||
    (typeof data.imageUrl === "string" && isAllowedPostImageUrl(data.imageUrl) ? data.imageUrl : undefined);

  return (
    <Link
      href={`/post/${data.id}`}
      onClick={(e) => e.stopPropagation()}
      className="mt-1.5 block max-w-sm rounded-lg border border-app bg-secondary/40 p-3 hover:bg-secondary/70 transition-colors"
    >
      {data.isAnnouncement && (
        <div className="flex items-center gap-1.5 text-[11px] text-amber-300 mb-1.5">
          <Megaphone size={11} /> 管理アカウントからの全体通知
        </div>
      )}
      <div className="flex items-center gap-2 text-xs text-muted min-w-0">
        <Avatar src={data.author.avatarUrl} name={data.author.displayName} size={20} />
        <span className="font-semibold text-primary truncate">{data.author.displayName}</span>
        <UserBadge isPrivate={data.author.isPrivate} isVerified={data.author.isVerified} isAdmin={data.author.isAdmin} size={12} />
        <span className="truncate">@{normalizeHandle(data.author.username)}</span>
        <span className="shrink-0">·</span>
        <span className="shrink-0">{timeAgo(data.createdAt)}</span>
      </div>
      {data.aiAnswer && (
        <div className="mt-2 inline-flex items-center gap-1 text-[11px] font-semibold text-[var(--accent)]">
          <Sparkles size={11} /> AI Studio の回答・全文を開く
        </div>
      )}
      {data.content && (
        <div className={`mt-1 text-sm whitespace-pre-wrap break-words ${data.aiAnswer ? "font-semibold line-clamp-2" : "line-clamp-3"}`}>{data.content}</div>
      )}
      {image && <img loading="lazy" src={image} alt="" className="mt-2 max-h-52 w-full object-cover rounded-md" />}
      <div className="mt-2 flex items-center gap-4 text-[11px] text-muted">
        <span className="inline-flex items-center gap-1"><MessageCircle size={12} /> {formatCount(data.counts?.replies || 0)}</span>
        <span className="inline-flex items-center gap-1"><Repeat2 size={12} /> {formatCount(data.counts?.reposts || 0)}</span>
        <span className="inline-flex items-center gap-1"><Heart size={12} /> {formatCount(data.counts?.likes || 0)}</span>
      </div>
    </Link>
  );
}
