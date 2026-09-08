"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { MessageCircle, Repeat2, Heart, Trash2, Check, Pin, Share2, Quote, Megaphone, Lock, MoreHorizontal, Bookmark, Star, Globe, Users, EyeOff, Image as ImageIcon, Send, Sparkles, ChevronRight } from "lucide-react";
import { useSession } from "next-auth/react";
import { formatClockTime, formatCount } from "@/lib/utils";
import LiveTimeAgo from "@/components/LiveTimeAgo";
import { getSocket } from "@/lib/socket";
import MentionText from "./MentionText";
import { aggregateReactions, ReactionItem } from "./ReactionBar";
import UserBadge from "./UserBadge";
import MentionInput from "./MentionInput";
import PostImages from "./PostImages";
import CharCountRing from "./CharCountRing";
import PollDisplay from "./PollDisplay";
import SendPostModal from "./SendPostModal";
import PostAiTools from "./PostAiTools";

// 公開範囲バッジの見た目定義
const VISIBILITY_META: Record<string, { label: string; color: string; Icon: any }> = {
  public:    { label: "全体公開",   color: "#3BA55D", Icon: Globe },
  followers: { label: "フォロワーのみ", color: "#5865F2", Icon: Users },
  close:     { label: "親しい友達",   color: "#4CC38A", Icon: Star },
  self:      { label: "自分だけ",     color: "#949BA4", Icon: EyeOff },
};

export default function PostCard({
  post,
  onDelete,
  linkToThread = true,
  index = 0,
  pinned = false,
  onTogglePin,
  pinDisabled = false,
  size = "default",
}: {
  post: any;
  onDelete?: () => void;
  linkToThread?: boolean;
  index?: number;
  pinned?: boolean;
  onTogglePin?: () => void;
  pinDisabled?: boolean;
  /** "large" = 投稿詳細で開いている本人のツイートを大きく見やすく表示する */
  size?: "default" | "large";
}) {
  const { data: session } = useSession();
  const router = useRouter();
  const meId = session?.user?.id;

  const [reposted, setReposted] = useState<boolean>(!!post.reposted);
  const [rpCount, setRpCount] = useState<number>(post._count?.reposts || 0);
  const [bookmarked, setBookmarked] = useState<boolean>(!!post.bookmarked);
  const [justBookmarked, setJustBookmarked] = useState(false);
  const [reactions, setReactions] = useState<ReactionItem[]>(() => aggregateReactions(post.reactions, meId));
  const [copied, setCopied] = useState(false);
  const [justLiked, setJustLiked] = useState(false);
  const [showRepostMenu, setShowRepostMenu] = useState(false);
  const [showShareMenu, setShowShareMenu] = useState(false);
  const [showSendModal, setShowSendModal] = useState(false);
  const [showMoreMenu, setShowMoreMenu] = useState(false);
  const [repostMenuPlacement, setRepostMenuPlacement] = useState<{ vertical: "down" | "up"; horizontal: "left" | "right" }>({ vertical: "down", horizontal: "left" });
  const [shareMenuPlacement, setShareMenuPlacement] = useState<{ vertical: "down" | "up"; horizontal: "left" | "right" }>({ vertical: "down", horizontal: "right" });
  const [moreMenuPlacement, setMoreMenuPlacement] = useState<{ vertical: "down" | "up"; horizontal: "left" | "right" }>({ vertical: "down", horizontal: "right" });
  const [quoteOpen, setQuoteOpen] = useState(false);
  const [quoteText, setQuoteText] = useState("");
  const [quoteLoading, setQuoteLoading] = useState(false);

  // 画面の端(下半分/右半分など)でドロップダウンが画面外にはみ出さないよう、
  // ボタンの画面上の位置から開く方向(上下/左右)を判定する
  const computeMenuPlacement = (el: HTMLElement): { vertical: "down" | "up"; horizontal: "left" | "right" } => {
    if (typeof window === "undefined") return { vertical: "down", horizontal: "left" };
    const rect = el.getBoundingClientRect();
    return {
      vertical: rect.top > window.innerHeight / 2 ? "up" : "down",
      horizontal: rect.left > window.innerWidth / 2 ? "right" : "left",
    };
  };

  const isMine = meId === post.author.id;
  const images: string[] = post.images?.length ? post.images : (post.imageUrl ? [post.imageUrl] : []);
  const isAiAnswerPost = typeof post.aiAnswer === "string" && post.aiAnswer.trim().length > 0;

  // 引用モードの判定: quoteMode="image-only" のときは元投稿の画像だけを見せる
  const quoteMode: string = post.quoteMode || "normal";
  const isImageOnlyQuote = quoteMode === "image-only" && !!post.quotePost;

  // 公開範囲バッジ (自分の投稿 / リビジョンでは他人にも見える)
  const vMeta = VISIBILITY_META[post.visibility] || null;

  useEffect(() => {
    setReactions(aggregateReactions(post.reactions, meId));
  }, [post.id, post.reactions, meId]);

  useEffect(() => {
    setReposted(!!post.reposted);
    setRpCount(post._count?.reposts || 0);
  }, [post.id, post.reposted, post._count?.reposts]);

  useEffect(() => {
    setBookmarked(!!post.bookmarked);
  }, [post.id, post.bookmarked]);

  const likeReaction = reactions.find((r) => r.emoji === "❤️");
  const isLiked = !!likeReaction?.reacted;
  const likeCount = likeReaction?.count || 0;
  const postUrl = typeof window !== "undefined" ? `${window.location.origin}/post/${post.id}` : `/post/${post.id}`;

  const repost = async () => {
    const prev = reposted;
    setShowRepostMenu(false);
    setReposted(!prev);
    setRpCount((c: number) => c + (prev ? -1 : 1));
    const res = await fetch(`/api/posts/${post.id}/repost`, { method: "POST" });
    if (!res.ok) {
      setReposted(prev);
      setRpCount((c: number) => c + (prev ? 1 : -1));
      return;
    }
    getSocket().emit("post:repost", { postId: post.id, reposted: !prev });
    // 通知は /api/posts/[id]/repost 側(サーバー)で保存 + プッシュ済み。
    // 以前はここでも emit しており、二重に通知が届くことがあった。
  };

  const submitQuote = async () => {
    if (quoteLoading) return;
    if (!quoteText.trim() && !post.id) return;
    setQuoteLoading(true);
    const res = await fetch("/api/posts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: quoteText, quotePostId: post.id }),
    });
    const data = await res.json().catch(() => ({}));
    setQuoteLoading(false);
    if (!res.ok) {
      alert(data.error || "引用リツイートに失敗しました");
      return;
    }
    setQuoteOpen(false);
    setQuoteText("");
    // 投稿の配信と通知は /api/posts 側で保存完了後に実施する。
  };

  const toggleLike = async () => {
    const wasLiked = isLiked;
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
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ emoji: "❤️" }),
      });
      if (!res.ok) throw new Error("failed");
      const data = await res.json();
      getSocket().emit("post:reaction", { postId: post.id, emoji: "❤️", reacted: data.reacted });
      // 通知は /api/posts/[id]/reaction 側(サーバー)で保存 + プッシュ済み
    } catch {
      setReactions((prev) => {
        const idx = prev.findIndex((r) => r.emoji === "❤️");
        if (idx < 0) return prev;
        const updated = [...prev];
        updated[idx] = { ...updated[idx], count: Math.max(0, updated[idx].count + (wasLiked ? 1 : -1)), reacted: wasLiked };
        return updated;
      });
    }
  };

  const toggleBookmark = async () => {
    const wasBookmarked = bookmarked;
    setBookmarked(!wasBookmarked);
    if (!wasBookmarked) {
      setJustBookmarked(true);
      window.setTimeout(() => setJustBookmarked(false), 400);
    }
    const res = await fetch(`/api/posts/${post.id}/bookmark`, { method: "POST" });
    if (!res.ok) setBookmarked(wasBookmarked);
  };

  const del = async () => {
    if (!confirm("この投稿を削除しますか?")) return;
    const res = await fetch(`/api/posts/${post.id}`, { method: "DELETE" });
    if (res.ok) {
      getSocket().emit("post:delete", { postId: post.id });
      onDelete?.();
    }
  };

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(postUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {}
    setShowShareMenu(false);
  };

  const nativeShare = async () => {
    try {
      if (navigator.share) await navigator.share({ title: `${post.author.displayName}さんの投稿`, url: postUrl, text: post.content?.slice(0, 120) || "投稿を共有" });
      else await copyLink();
    } catch {}
    setShowShareMenu(false);
  };

  const enterDelay = Math.min(index, 8) * 35;
  const quotedImages: string[] = post.quotePost?.images?.length ? post.quotePost.images : (post.quotePost?.imageUrl ? [post.quotePost.imageUrl] : []);
  const closeTone = post.visibility === "close" ? "border-l-[3px] border-l-[#4CC38A]" : "";
  const selfTone  = post.visibility === "self"  ? "border-l-[3px] border-l-[#949BA4] opacity-90" : "";
  const announcementTone = post.isAnnouncement ? "border-amber-400/30 bg-amber-400/[0.05]" : "";
  const mainPostTimeLabel = linkToThread ? null : formatClockTime(post.createdAt);
  const quotePostTimeLabel = post.quotePost ? (linkToThread ? null : formatClockTime(post.quotePost.createdAt)) : "";
  const actionMenuOpen = showRepostMenu || showShareMenu || showMoreMenu;

  const getEventElement = (target: EventTarget | null) => {
    if (!target) return null;
    return target instanceof Element
      ? target
      : target instanceof Node && target.parentElement
      ? target.parentElement
      : null;
  };

  const isInteractiveElement = (target: EventTarget | null) => {
    const element = getEventElement(target);
    if (!element) return false;
    return !!element.closest("a,button,input,textarea,select,label,[role='button']");
  };

  const shouldIgnoreThreadNavigation = (target: EventTarget | null) => {
    const element = getEventElement(target);
    if (!element) return false;
    return isInteractiveElement(target) || !!element.closest("[data-no-thread-link]");
  };

  const openThread = () => {
    if (!linkToThread) return;
    router.push(`/post/${post.id}`);
  };

  const handleArticleClick = (event: React.MouseEvent<HTMLElement>) => {
    if (!linkToThread || shouldIgnoreThreadNavigation(event.target)) return;
    openThread();
  };

  const handleArticleKeyDown = (event: React.KeyboardEvent<HTMLElement>) => {
    if (!linkToThread || shouldIgnoreThreadNavigation(event.target)) return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      openThread();
    }
  };

  const openQuotePost = () => {
    if (!post.quotePost?.id) return;
    router.push(`/post/${post.quotePost.id}`);
  };

  const handleQuotePostClick = (event: React.MouseEvent<HTMLElement>) => {
    if (isInteractiveElement(event.target)) return;
    event.stopPropagation();
    openQuotePost();
  };

  const handleQuotePostKeyDown = (event: React.KeyboardEvent<HTMLElement>) => {
    event.stopPropagation();
    if (event.currentTarget !== event.target) return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      openQuotePost();
    }
  };

  return (
    <>
      <article
        className={`post-enter post-shell relative border-b border-app ${size === "large" ? "py-4 post-shell-featured" : "py-3"} hover:bg-secondary/50 transition-colors ${announcementTone} ${closeTone} ${selfTone} ${actionMenuOpen ? "z-40" : "z-0"} ${linkToThread ? "cursor-pointer" : ""}`}
        style={{ "--enter-delay": `${enterDelay}ms` } as React.CSSProperties}
        onClick={handleArticleClick}
        onKeyDown={handleArticleKeyDown}
        role={linkToThread ? "link" : undefined}
        tabIndex={linkToThread ? 0 : undefined}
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
        {post.isAnnouncement && (
          <div className="flex items-center gap-2 text-xs text-amber-300 mb-2 ml-10">
            <Megaphone size={14} /> 管理アカウントからの全体通知
          </div>
        )}
        {post.visibility === "close" && (
          <div className="flex items-center gap-2 text-xs mb-2 ml-10" style={{ color: "#4CC38A" }}>
            <Star size={13} fill="currentColor" /> 親しい友達のみに公開
          </div>
        )}
        {post.visibility === "self" && (
          <div className="flex items-center gap-2 text-xs mb-2 ml-10 text-muted">
            <EyeOff size={13} /> 自分だけに見えるメモ
          </div>
        )}
        {post.visibility === "followers" && (
          <div className="flex items-center gap-2 text-xs mb-2 ml-10" style={{ color: "#5865F2" }}>
            <Users size={13} /> フォロワー限定の投稿
          </div>
        )}
        <div className="flex gap-3">
          <Link href={`/profile/${post.author.username}`} className="press-scale shrink-0">
            <div className={`${size === "large" ? "w-14 h-14 text-lg" : "w-10 h-10"} rounded-full accent-bg flex items-center justify-center text-white font-bold overflow-hidden`}>
              {post.author.avatarUrl ? <img src={post.author.avatarUrl} className="w-full h-full object-cover" alt="" /> : post.author.displayName?.[0]}
            </div>
          </Link>
          <div className="flex-1 min-w-0">
            <div className={`post-meta flex items-center gap-2 text-sm flex-wrap ${!linkToThread ? "pr-9" : ""}`}>
              <Link href={`/profile/${post.author.username}`} className="font-bold hover:underline inline-flex items-center gap-1.5">
                {post.author.displayName}
                <UserBadge isPrivate={post.author.isPrivate} isVerified={post.author.isVerified} isAdmin={post.author.isAdmin} size={15} />
              </Link>
              <span className="text-muted">@{post.author.username}</span>
              <span className="text-muted">·</span>
              <span className="text-muted" title={formatClockTime(post.createdAt, true)}>{mainPostTimeLabel ?? <LiveTimeAgo date={post.createdAt} />}</span>
              {vMeta && post.visibility !== "public" && (
                <span
                  className="inline-flex items-center gap-1 text-[10px] font-semibold rounded-full px-1.5 py-[1px] border"
                  style={{ color: vMeta.color, borderColor: `${vMeta.color}55`, background: `${vMeta.color}12` }}
                  title={vMeta.label}
                >
                  <vMeta.Icon size={10} /> {vMeta.label}
                </span>
              )}
              {isMine && (
                <div className="relative ml-auto">
                  <button
                    onClick={(e) => { e.stopPropagation(); const next = !showMoreMenu; if (next) setMoreMenuPlacement(computeMenuPlacement(e.currentTarget)); setShowMoreMenu(next); setShowRepostMenu(false); setShowShareMenu(false); }}
                    className="icon-action icon-action-round text-muted hover:text-primary"
                    style={{ "--hover-bg": "rgba(255,255,255,.08)" } as React.CSSProperties}
                    title="その他"
                  >
                    <MoreHorizontal size={16} />
                  </button>
                  {showMoreMenu && (
                    <div className={`absolute ${moreMenuPlacement.vertical === "up" ? "bottom-full mb-2" : "top-full mt-2"} ${moreMenuPlacement.horizontal === "right" ? "right-0" : "left-0"} w-48 rounded-2xl border border-app bg-secondary shadow-2xl z-20 overflow-hidden`} data-no-thread-link onClick={(e) => e.stopPropagation()}>
                      {onTogglePin && (
                        <button
                          onClick={() => { onTogglePin(); setShowMoreMenu(false); }}
                          disabled={pinDisabled}
                          className="w-full text-left px-3 py-2 text-sm hover:bg-tertiary inline-flex items-center gap-2 disabled:opacity-50"
                        >
                          <Pin size={15} fill={pinned ? "currentColor" : "none"} className={pinned ? "text-[var(--accent)]" : ""} />
                          {pinned ? "ピン留めを解除" : "プロフィールに固定"}
                        </button>
                      )}
                      <button onClick={(e) => { e.stopPropagation(); setShowMoreMenu(false); del(); }} className="w-full text-left px-3 py-2 text-sm hover:bg-tertiary inline-flex items-center gap-2 text-red-400">
                        <Trash2 size={15} /> 削除
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
            <div className="mt-1">
              {post.replyToUsername && <div className="text-xs text-muted mb-0.5">@{post.replyToUsername} への返信</div>}
              {post.author.isPrivate && <div className="text-[11px] text-muted mb-1 inline-flex items-center gap-1"><Lock size={11} /> 鍵アカウント</div>}
              {isAiAnswerPost ? (
                linkToThread ? (
                  <button
                    type="button"
                    data-no-thread-link
                    onClick={(event) => { event.stopPropagation(); openThread(); }}
                    className="mt-2 w-full max-w-2xl rounded-2xl border border-[var(--accent)]/30 bg-[var(--accent)]/[0.07] p-3 text-left transition-colors hover:bg-[var(--accent)]/[0.13]"
                    aria-label="AI Studioの回答全文を開く"
                  >
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--accent)]">
                      <Sparkles size={13} /> AI Studio の回答
                    </div>
                    <div className="mt-1.5 text-sm font-semibold text-primary whitespace-pre-wrap break-words">{post.content}</div>
                    <div className="mt-2 inline-flex items-center gap-1 text-xs text-muted">
                      回答全文を開く <ChevronRight size={13} />
                    </div>
                  </button>
                ) : (
                  <section className="mt-3 rounded-2xl border border-[var(--accent)]/30 bg-[var(--accent)]/[0.07] p-4">
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--accent)]">
                      <Sparkles size={13} /> AI Studio の回答
                    </div>
                    <h1 className="mt-1.5 text-base font-semibold text-primary whitespace-pre-wrap break-words">{post.content}</h1>
                    <div className="mt-3 whitespace-pre-wrap break-words text-[15px] leading-7">
                      <MentionText content={post.aiAnswer} />
                    </div>
                  </section>
                )
              ) : (
                <>
                  <MentionText content={post.content} />
                  <PostAiTools postId={post.id} content={post.content} enableSummary={!linkToThread} />
                </>
              )}
            </div>
            {post.quotePost && !isImageOnlyQuote && (
              <div
                className="mt-3 rounded-2xl border border-app p-3 hover:bg-secondary/40 transition-colors cursor-pointer"
                data-no-thread-link
                role="link"
                tabIndex={0}
                aria-label="引用先の投稿を開く"
                onClick={handleQuotePostClick}
                onKeyDown={handleQuotePostKeyDown}
              >
                <div className="text-xs text-muted inline-flex items-center gap-1.5 flex-wrap">
                  <span className="font-medium text-primary">{post.quotePost.author.displayName}</span>
                  <UserBadge isPrivate={post.quotePost.author.isPrivate} isVerified={post.quotePost.author.isVerified} isAdmin={post.quotePost.author.isAdmin} size={13} />
                  <span>@{post.quotePost.author.username}</span>
                  <span>·</span>
                  <span title={formatClockTime(post.quotePost.createdAt, true)}>{quotePostTimeLabel ?? <LiveTimeAgo date={post.quotePost.createdAt} />}</span>
                  {post.quotePost.isAnnouncement && <span className="text-amber-300">お知らせ</span>}
                </div>
                <div className="mt-1 text-sm">
                  <MentionText content={post.quotePost.content} />
                </div>
                {quotedImages.length > 0 && <PostImages images={quotedImages} rounded="rounded-xl" />}
              </div>
            )}
            {post.quotePost && isImageOnlyQuote && quotedImages.length > 0 && (
              <div
                className="mt-3 rounded-2xl border border-app p-2 hover:bg-secondary/40 transition-colors cursor-pointer image-only-quote"
                data-no-thread-link
                role="link"
                tabIndex={0}
                aria-label="引用元の画像を開く"
                onClick={handleQuotePostClick}
                onKeyDown={handleQuotePostKeyDown}
              >
                <div className="mb-1.5 flex items-center gap-1.5 text-[10px] text-muted">
                  <ImageIcon size={11} /> 画像を引用
                  <span>·</span>
                  <span className="font-medium text-primary">@{post.quotePost.author.username}</span>
                </div>
                <PostImages images={quotedImages} rounded="rounded-xl" />
              </div>
            )}
            {post.poll && <PollDisplay poll={post.poll} />}
            {images.length > 0 && <PostImages images={images} />}
            <div className="post-actions mt-3 text-muted text-sm" data-no-thread-link onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
              {linkToThread ? (
                <Link href={`/post/${post.id}?reply=1`} className="icon-action hover:text-[var(--action-reply)]" style={{ "--hover-bg": "var(--action-reply-bg)" } as React.CSSProperties}>
                  <MessageCircle size={18} /> <span key={post._count?.replies} className="count-bump tabular-nums">{formatCount(post._count?.replies || 0)}</span>
                </Link>
              ) : (
                <span className="icon-action">
                  <MessageCircle size={18} /> <span className="tabular-nums">{formatCount(post._count?.replies || 0)}</span>
                </span>
              )}
              <div className={`relative ${showRepostMenu ? "z-30" : ""}`}>
                <button type="button" onClick={(e) => { e.stopPropagation(); const next = !showRepostMenu; if (next) setRepostMenuPlacement(computeMenuPlacement(e.currentTarget)); setShowRepostMenu(next); setShowShareMenu(false); setShowMoreMenu(false); }} className={`icon-action hover:text-[var(--action-repost)] ${reposted ? "text-[var(--action-repost)]" : ""}`} style={{ "--hover-bg": "var(--action-repost-bg)" } as React.CSSProperties}>
                  <Repeat2 size={18} />
                  <span key={rpCount} className="count-bump tabular-nums">{formatCount(rpCount)}</span>
                </button>
                {showRepostMenu && (
                  <div className={`absolute ${repostMenuPlacement.vertical === "up" ? "bottom-full mb-2" : "top-full mt-2"} ${repostMenuPlacement.horizontal === "right" ? "right-0" : "left-0"} w-44 rounded-2xl border border-app bg-secondary shadow-2xl z-50 overflow-hidden`} data-no-thread-link onClick={(e) => e.stopPropagation()}>
                    <button type="button" onClick={(e) => { e.stopPropagation(); repost(); }} className="w-full text-left px-3 py-2 text-sm hover:bg-tertiary inline-flex items-center gap-2">
                      <Repeat2 size={15} /> {reposted ? "リポストを取り消す" : "リポスト"}
                    </button>
                    <button type="button" onClick={(e) => { e.stopPropagation(); setQuoteOpen(true); setShowRepostMenu(false); }} className="w-full text-left px-3 py-2 text-sm hover:bg-tertiary inline-flex items-center gap-2">
                      <Quote size={15} /> 引用リポスト
                    </button>
                  </div>
                )}
              </div>
              <button onClick={(e) => { e.stopPropagation(); toggleLike(); }} className={`like-btn icon-action hover:text-[var(--action-like)] ${isLiked ? "text-[var(--action-like)]" : ""} ${justLiked ? "just-liked" : ""}`} style={{ "--hover-bg": "var(--action-like-bg)", "--like-color": "var(--action-like)" } as React.CSSProperties}>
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
              <button
                type="button"
                onClick={(e) => { e.stopPropagation(); toggleBookmark(); }}
                className={`like-btn icon-action icon-action-round hover:text-[var(--accent)] ${bookmarked ? "text-[var(--accent)]" : ""} ${justBookmarked ? "just-liked" : ""}`}
                style={{ "--hover-bg": "rgba(88,101,242,.1)" } as React.CSSProperties}
                title={bookmarked ? "ブックマークを解除" : "ブックマークに追加"}
              >
                <Bookmark size={16} className="like-icon" fill={bookmarked ? "currentColor" : "none"} />
              </button>
              <div className={`relative ${showShareMenu ? "z-30" : ""}`}>
                <button type="button" onClick={(e) => { e.stopPropagation(); const next = !showShareMenu; if (next) setShareMenuPlacement(computeMenuPlacement(e.currentTarget)); setShowShareMenu(next); setShowRepostMenu(false); setShowMoreMenu(false); }} className="icon-action icon-action-round hover:text-[var(--action-share)]" style={{ "--hover-bg": "var(--action-share-bg)" } as React.CSSProperties} title="共有">
                  {copied ? <Check size={16} className="text-green-400" /> : <Share2 size={16} />}
                </button>
                {showShareMenu && (
                  <div className={`absolute ${shareMenuPlacement.vertical === "up" ? "bottom-full mb-2" : "top-full mt-2"} ${shareMenuPlacement.horizontal === "right" ? "right-0" : "left-0"} w-52 rounded-2xl border border-app bg-secondary shadow-2xl z-50 overflow-hidden`} data-no-thread-link onClick={(e) => e.stopPropagation()}>
                    <button type="button" onClick={(e) => { e.stopPropagation(); setShowShareMenu(false); setShowSendModal(true); }} className="w-full text-left px-3 py-2 text-sm hover:bg-tertiary inline-flex items-center gap-2">
                      <Send size={14} /> DM/サーバーに送信
                    </button>
                    <button type="button" onClick={(e) => { e.stopPropagation(); copyLink(); }} className="w-full text-left px-3 py-2 text-sm hover:bg-tertiary">リンクをコピー</button>
                    <button type="button" onClick={(e) => { e.stopPropagation(); nativeShare(); }} className="w-full text-left px-3 py-2 text-sm hover:bg-tertiary">共有シートを開く</button>
                    <div className="px-3 py-2 text-xs text-muted border-t border-app">コピーしたリンクはDMやサーバーでそのまま共有できます。</div>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      </article>

      {quoteOpen && (
        <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50" data-no-thread-link onClick={() => setQuoteOpen(false)}>
          <div className="card w-full max-w-xl modal-panel" onClick={(e) => e.stopPropagation()}>
            <div className="font-bold text-lg mb-3">引用リツイート</div>
            <MentionInput
              multiline
              rows={4}
              className="input min-h-[110px] resize-none"
              placeholder="コメントを追加"
              value={quoteText}
              onChange={setQuoteText}
              maxLength={500}
              onSubmit={submitQuote}
            />
            <div className="mt-3 rounded-2xl border border-app p-3 bg-tertiary/30">
              <div className="text-xs text-muted inline-flex items-center gap-1.5">
                <span className="font-medium text-primary">{post.author.displayName}</span>
                <UserBadge isPrivate={post.author.isPrivate} isVerified={post.author.isVerified} isAdmin={post.author.isAdmin} size={13} />
                <span>@{post.author.username}</span>
              </div>
              <div className="mt-1 text-sm"><MentionText content={post.content} /></div>
            </div>
            <div className="flex items-center justify-between mt-3">
              <CharCountRing length={quoteText.length} max={500} />
              <div className="flex gap-2">
                <button className="btn-ghost" onClick={() => setQuoteOpen(false)}>キャンセル</button>
                <button className="btn" onClick={submitQuote} disabled={quoteLoading || quoteText.length > 500}>{quoteLoading ? "送信中..." : "投稿"}</button>
              </div>
            </div>
          </div>
        </div>
      )}
      {showSendModal && (
        <SendPostModal
          postUrl={postUrl}
          postAuthorName={post.author.displayName}
          onClose={() => setShowSendModal(false)}
        />
      )}
    </>
  );
}
