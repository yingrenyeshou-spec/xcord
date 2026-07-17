"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { MessageCircle, Repeat2, Heart, Trash2, Link2, Check, Pin } from "lucide-react";
import { useSession } from "next-auth/react";
import { timeAgo, formatCount } from "@/lib/utils";
import { getSocket } from "@/lib/socket";
import MentionText from "./MentionText";
import { aggregateReactions, ReactionItem } from "./ReactionBar";

export default function PostCard({
  post,
  onDelete,
  linkToThread = true,
  index = 0,
  pinned = false,
  onTogglePin,
  pinDisabled = false,
}: {
  post: any;
  onDelete?: () => void;
  linkToThread?: boolean;
  index?: number;
  pinned?: boolean;
  onTogglePin?: () => void;
  pinDisabled?: boolean;
}) {
  const { data: session } = useSession();
  const meId = session?.user?.id;

  const [reposted, setReposted] = useState<boolean>(!!post.reposted);
  const [rpCount, setRpCount] = useState<number>(post._count?.reposts || 0);
  const [reactions, setReactions] = useState<ReactionItem[]>(() => aggregateReactions(post.reactions, meId));
  const [copied, setCopied] = useState(false);
  const [justLiked, setJustLiked] = useState(false);

  const isMine = meId === post.author.id;
  const images: string[] = post.images?.length ? post.images : (post.imageUrl ? [post.imageUrl] : []);

  // サーバーから届いた最新データ(post.reactions / post.reposted)が変わったら、
  // ローカルの表示状態をそれに合わせて再同期する。
  // これをやらないと、セッション読み込みが遅れて「いいね済みなのに未いいね表示になる」
  // ことや、一覧が裏で再取得されても件数が更新されず古いままになる不具合が起きる。
  useEffect(() => {
    setReactions(aggregateReactions(post.reactions, meId));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [post.id, post.reactions, meId]);

  useEffect(() => {
    setReposted(!!post.reposted);
    setRpCount(post._count?.reposts || 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [post.id, post.reposted, post._count?.reposts]);

  const likeReaction = reactions.find((r) => r.emoji === "❤️");
  const isLiked = !!likeReaction?.reacted;
  const likeCount = likeReaction?.count || 0;

  const repost = async () => {
    const prev = reposted;
    setReposted(!prev);
    setRpCount((c: number) => c + (prev ? -1 : 1));
    const res = await fetch(`/api/posts/${post.id}/repost`, { method: "POST" });
    if (!res.ok) { setReposted(prev); setRpCount((c: number) => c + (prev ? 1 : -1)); return; }
    getSocket().emit("post:repost", { postId: post.id, reposted: !prev });
    if (!prev) getSocket().emit("notify", { to: post.author.id, notification: { type: "repost", postId: post.id } });
  };

  const toggleLike = async () => {
    const wasLiked = isLiked;

    // 楽観的更新(即座に見た目を反映してモーションを気持ちよくする)
    setReactions((prev) => {
      const idx = prev.findIndex((r) => r.emoji === "❤️");
      if (idx >= 0) {
        const updated = [...prev];
        updated[idx] = { ...updated[idx], count: Math.max(0, updated[idx].count + (wasLiked ? -1 : 1)), reacted: !wasLiked };
        return updated;
      }
      return [...prev, { emoji: "❤️", count: 1, reacted: true }];
    });
    if (!wasLiked) {
      setJustLiked(true);
      window.setTimeout(() => setJustLiked(false), 500);
    }

    try {
      const res = await fetch(`/api/posts/${post.id}/reaction`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ emoji: "❤️" }),
      });
      if (!res.ok) throw new Error("failed");
      const data = await res.json();
      getSocket().emit("post:reaction", { postId: post.id, emoji: "❤️", reacted: data.reacted });
      if (data.reacted) getSocket().emit("notify", { to: post.author.id, notification: { type: "like", postId: post.id } });
    } catch {
      // 失敗したら元に戻す
      setReactions((prev) => {
        const idx = prev.findIndex((r) => r.emoji === "❤️");
        if (idx < 0) return prev;
        const updated = [...prev];
        updated[idx] = { ...updated[idx], count: Math.max(0, updated[idx].count + (wasLiked ? 1 : -1)), reacted: wasLiked };
        return updated;
      });
    }
  };

  const del = async () => {
    if (!confirm("この投稿を削除しますか?")) return;
    const res = await fetch(`/api/posts/${post.id}`, { method: "DELETE" });
    if (res.ok) { getSocket().emit("post:delete", { postId: post.id }); onDelete?.(); }
  };

  const copyLink = async () => {
    const url = `${window.location.origin}/post/${post.id}`;
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {}
  };

  const enterDelay = Math.min(index, 8) * 35;

  return (
    <article
      className="post-enter border-b border-app px-4 py-3 hover:bg-secondary/50 transition-colors"
      style={{ "--enter-delay": `${enterDelay}ms` } as React.CSSProperties}
    >
      {post.repostedBy && (
        <div className="flex items-center gap-2 text-xs text-muted mb-1.5 ml-10">
          <Repeat2 size={14} /> {post.repostedBy.displayName}さんがリポスト
        </div>
      )}
      {pinned && !post.repostedBy && (
        <div className="flex items-center gap-2 text-xs text-muted mb-1.5 ml-10">
          <Pin size={14} /> 固定された投稿
        </div>
      )}
      <div className="flex gap-3">
        <Link href={`/profile/${post.author.username}`} className="press-scale shrink-0">
          <div className="w-10 h-10 rounded-full accent-bg flex items-center justify-center text-white font-bold overflow-hidden">
            {post.author.avatarUrl ? <img src={post.author.avatarUrl} className="w-full h-full object-cover" alt="" /> : post.author.displayName?.[0]}
          </div>
        </Link>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 text-sm">
            <Link href={`/profile/${post.author.username}`} className="font-bold hover:underline">{post.author.displayName}</Link>
            <span className="text-muted">@{post.author.username}</span>
            <span className="text-muted">·</span>
            <span className="text-muted">{timeAgo(post.createdAt)}</span>
            {isMine && onTogglePin && (
              <button
                onClick={onTogglePin}
                disabled={pinDisabled}
                className={`icon-action ml-auto ${pinned ? "text-[var(--accent)]" : "text-muted hover:text-[var(--accent)]"}`}
                style={{ "--hover-bg": "rgba(88,101,242,.12)" } as React.CSSProperties}
                title={pinned ? "ピン留めを解除" : "プロフィールに固定"}
              >
                <Pin size={16} fill={pinned ? "currentColor" : "none"} />
              </button>
            )}
            {isMine && (
              <button onClick={del} className={`icon-action ${onTogglePin ? "" : "ml-auto"} text-muted hover:text-red-400`} style={{ "--hover-bg": "rgba(239,68,68,.12)" } as React.CSSProperties} title="削除">
                <Trash2 size={16} />
              </button>
            )}
          </div>
          <div className="mt-1">
            {post.replyToUsername && (
              <div className="text-xs text-muted mb-0.5">@{post.replyToUsername} への返信</div>
            )}
            <MentionText content={post.content} />
          </div>
          {images.length > 0 && (
            <div className={`grid gap-1 mt-2 ${images.length > 1 ? "grid-cols-2" : "grid-cols-1"}`}>
              {images.map((img, i) => (
                <div key={i} className="rounded-lg overflow-hidden max-h-80">
                  <img src={img} className="w-full h-full max-h-80 object-cover transition-transform duration-300 hover:scale-[1.03]" alt="" />
                </div>
              ))}
            </div>
          )}
          <div className="flex items-center gap-1 mt-3 text-muted text-sm">
            {linkToThread ? (
              <Link href={`/post/${post.id}`} className="icon-action hover:text-blue-400" style={{ "--hover-bg": "rgba(96,165,250,.12)" } as React.CSSProperties}>
                <MessageCircle size={18} /> <span key={post._count?.replies} className="count-bump tabular-nums">{formatCount(post._count?.replies || 0)}</span>
              </Link>
            ) : (
              <span className="icon-action">
                <MessageCircle size={18} /> <span className="tabular-nums">{formatCount(post._count?.replies || 0)}</span>
              </span>
            )}
            <button
              onClick={repost}
              className={`icon-action hover:text-green-400 ${reposted ? "text-green-400" : ""}`}
              style={{ "--hover-bg": "rgba(74,222,128,.12)" } as React.CSSProperties}
            >
              <Repeat2 size={18} />
              <span key={rpCount} className="count-bump tabular-nums">{formatCount(rpCount)}</span>
            </button>
            <button
              onClick={toggleLike}
              className={`like-btn icon-action hover:text-rose-400 ${isLiked ? "text-rose-500" : ""} ${justLiked ? "just-liked" : ""}`}
              style={{ "--hover-bg": "rgba(244,63,94,.12)", "--like-color": "#f43f5e" } as React.CSSProperties}
            >
              <span className="relative inline-flex items-center justify-center">
                <Heart size={18} className="like-icon" fill={isLiked ? "currentColor" : "none"} />
                <span className="burst-ring" />
                <span className="spark" style={{ "--sx": "-10px", "--sy": "-8px" } as React.CSSProperties} />
                <span className="spark" style={{ "--sx": "10px", "--sy": "-8px" } as React.CSSProperties} />
                <span className="spark" style={{ "--sx": "-10px", "--sy": "8px" } as React.CSSProperties} />
                <span className="spark" style={{ "--sx": "10px", "--sy": "8px" } as React.CSSProperties} />
              </span>
              <span key={likeCount} className="count-bump tabular-nums">{formatCount(likeCount)}</span>
            </button>
            <button onClick={copyLink} className="icon-action hover:text-blue-400 ml-auto" style={{ "--hover-bg": "rgba(96,165,250,.12)" } as React.CSSProperties} title="リンクをコピー">
              {copied ? <Check size={16} className="text-green-400" /> : <Link2 size={16} />}
            </button>
          </div>
        </div>
      </div>
    </article>
  );
}
