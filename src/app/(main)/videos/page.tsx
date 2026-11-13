"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  Bookmark,
  ChevronLeft,
  Heart,
  MessageCircle,
  Play,
  Repeat2,
  Share2,
  Volume2,
  VolumeX,
} from "lucide-react";
import { useSession } from "next-auth/react";
import Avatar from "@/components/Avatar";
import UserBadge from "@/components/UserBadge";
import MentionText from "@/components/MentionText";
import LiveTimeAgo from "@/components/LiveTimeAgo";
import { toReactionItems } from "@/components/ReactionBar";
import { getAttachmentKind } from "@/lib/attachments";
import { findAttachmentMeta } from "@/lib/videoLimits";
import { formatCount } from "@/lib/utils";

const fetcher = (url: string) => fetch(url).then((r) => r.json());
const PAGE_SIZE = 50;

// ショート動画フィード (TikTok / Reels / Shorts 風)。
// 動画付き投稿だけを集めた全画面・縦スワイプのフィード。1画面1動画、
// 見えている動画だけ自動再生 (IntersectionObserver)、右側にいいね・
// 返信・リポスト・保存・共有を並べる。取得はホームと同じ複合カーソル
// (createdAt, id) の時系列で、GET /api/posts?scope=video を使う。
// レスポンスは他の投稿スコープと同じ投稿配列の形を想定している。

function formatDuration(sec: number | null | undefined): string | null {
  if (sec === null || sec === undefined || !Number.isFinite(sec) || sec < 0) return null;
  const s = Math.round(sec);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

// 投稿の添付から最初の動画 URL を抜く。動画が無ければ null。
function videoUrlOf(post: any): string | null {
  const urls: string[] = post.images?.length ? post.images : post.imageUrl ? [post.imageUrl] : [];
  return urls.find((u) => getAttachmentKind(u) === "video") ?? null;
}

export default function VideosPage() {
  const { data: session } = useSession();
  const meId = session?.user?.id;
  const [posts, setPosts] = useState<any[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [cursorId, setCursorId] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  // 画面に入っている動画だけ自動再生する。既定はミュート (自動再生の条件)。
  const [activeIndex, setActiveIndex] = useState(0);
  const [muted, setMuted] = useState(true);
  const scrollRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<(HTMLDivElement | null)[]>([]);

  // 動画だけを残す (scope=video の保険: 動画無しの投稿が混ざっても弾く)。
  const videoPosts = (posts || []).filter((p) => videoUrlOf(p));

  const loadMore = useCallback(async () => {
    if (loadingMore || !hasMore) return;
    if (!cursor) return;
    setLoadingMore(true);
    try {
      const data = await fetcher(
        `/api/posts?scope=video&cursor=${encodeURIComponent(cursor)}${cursorId ? `&cursorId=${encodeURIComponent(cursorId)}` : ""}`
      );
      const list = Array.isArray(data) ? data : [];
      setPosts((prev) => {
        const existing = new Set((prev || []).map((p: any) => p.id));
        return [...(prev || []), ...list.filter((p: any) => !existing.has(p.id))];
      });
      setCursor(list.length > 0 ? list[list.length - 1].createdAt : cursor);
      setCursorId(list.length > 0 ? list[list.length - 1].id : cursorId);
      setHasMore(list.length >= PAGE_SIZE);
    } finally {
      setLoadingMore(false);
    }
  }, [cursor, cursorId, hasMore, loadingMore]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const data = await fetcher("/api/posts?scope=video");
      if (cancelled) return;
      const list = Array.isArray(data) ? data : [];
      setPosts(list);
      setCursor(list.length > 0 ? list[list.length - 1].createdAt : null);
      setCursorId(list.length > 0 ? list[list.length - 1].id : null);
      setHasMore(list.length >= PAGE_SIZE);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // 末尾に近づいたら次のページを足す。
  useEffect(() => {
    if (videoPosts.length > 0 && activeIndex >= videoPosts.length - 3) loadMore();
  }, [activeIndex, videoPosts.length, loadMore]);

  // どの動画が画面に入っているかを監視し、入っているものだけ再生する。
  useEffect(() => {
    const root = scrollRef.current;
    if (!root) return;
    const observer = new IntersectionObserver(
      (entries) => {
        let best: { index: number; ratio: number } | null = null;
        for (const e of entries) {
          if (!e.isIntersecting) continue;
          const idx = Number((e.target as HTMLElement).dataset.index);
          if (Number.isNaN(idx)) continue;
          if (!best || e.intersectionRatio > best.ratio) best = { index: idx, ratio: e.intersectionRatio };
        }
        if (best) setActiveIndex(best.index);
      },
      { root, threshold: [0.5, 0.6, 0.8] }
    );
    itemRefs.current.forEach((el) => el && observer.observe(el));
    return () => observer.disconnect();
  }, [videoPosts.length]);

  // キーボード: ↑/↓ (k/j) で前後の動画へ、m でミュート切替。
  const goTo = useCallback((index: number) => {
    const el = itemRefs.current[index];
    if (!el) return;
    el.scrollIntoView({ behavior: "smooth", block: "start" });
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
      if (e.key === "ArrowDown" || e.key === "j") {
        e.preventDefault();
        goTo(Math.min(activeIndex + 1, videoPosts.length - 1));
      } else if (e.key === "ArrowUp" || e.key === "k") {
        e.preventDefault();
        goTo(Math.max(activeIndex - 1, 0));
      } else if (e.key === "m") {
        setMuted((m) => !m);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [activeIndex, videoPosts.length, goTo]);

  return (
    <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden bg-black">
      {/* 上部オーバーレイ: 戻る・タイトル・ミュート切替 */}
      <div className="pointer-events-none absolute inset-x-0 top-0 z-20 bg-gradient-to-b from-black/60 to-transparent px-3 pb-8 pt-3">
        <div className="flex items-center justify-between">
          <Link
            href="/home"
            className="pointer-events-auto flex items-center gap-0.5 rounded-full bg-black/40 px-2 py-1.5 text-sm font-bold text-white transition-colors hover:bg-black/60"
          >
            <ChevronLeft size={20} />
            ホーム
          </Link>
          <span className="text-base font-bold text-white [text-shadow:0_1px_2px_rgba(0,0,0,0.6)]">動画</span>
          <button
            type="button"
            onClick={() => setMuted((m) => !m)}
            className="pointer-events-auto rounded-full bg-black/40 p-2 text-white transition-colors hover:bg-black/60"
            title={muted ? "音声をオンにする (m)" : "ミュートする (m)"}
            aria-label={muted ? "音声をオンにする" : "ミュートする"}
          >
            {muted ? <VolumeX size={20} /> : <Volume2 size={20} />}
          </button>
        </div>
      </div>

      {posts === null ? (
        <div className="flex min-h-0 flex-1 items-center justify-center">
          <div className="text-sm text-white/60">読み込み中...</div>
        </div>
      ) : videoPosts.length === 0 ? (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
          <div className="text-base font-bold text-white">まだ動画の投稿がありません</div>
          <div className="text-sm text-white/60">動画付きの投稿があると、ここに縦スワイプで流れてきます</div>
          <Link href="/home" className="mt-2 rounded-full bg-white px-5 py-2 text-sm font-bold text-black press-scale">
            ホームに戻る
          </Link>
        </div>
      ) : (
        <div ref={scrollRef} className="no-scrollbar min-h-0 flex-1 snap-y snap-mandatory overflow-y-auto">
          {videoPosts.map((p: any, i: number) => (
            <div
              key={p.id}
              ref={(el) => {
                itemRefs.current[i] = el;
              }}
              data-index={i}
              className="h-full"
            >
              <VideoItem post={p} videoUrl={videoUrlOf(p)!} active={i === activeIndex} muted={muted} meId={meId} />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function VideoItem({
  post,
  videoUrl,
  active,
  muted,
  meId,
}: {
  post: any;
  videoUrl: string;
  active: boolean;
  muted: boolean;
  meId?: string;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const meta = findAttachmentMeta(post.attachmentMeta, videoUrl);
  const [reactions, setReactions] = useState(() => toReactionItems(post.reactions, meId));
  const [reposted, setReposted] = useState<boolean>(!!post.reposted);
  const [rpCount, setRpCount] = useState<number>(post._count?.reposts || 0);
  const [bookmarked, setBookmarked] = useState<boolean>(!!post.bookmarked);
  const [paused, setPaused] = useState(false);
  const [progress, setProgress] = useState(0);
  const [duration, setDuration] = useState<number | null>(meta?.durationSec ?? null);
  const [copied, setCopied] = useState(false);
  const [burst, setBurst] = useState(0);
  const clickTimer = useRef<number | null>(null);

  const likeReaction = reactions.find((r) => r.emoji === "❤️");
  const isLiked = !!likeReaction?.reacted;
  const likeCount = likeReaction?.count || 0;
  const durationLabel = formatDuration(duration);
  const postUrl = typeof window !== "undefined" ? `${window.location.origin}/post/${post.id}` : `/post/${post.id}`;

  useEffect(() => {
    setReactions(toReactionItems(post.reactions, meId));
  }, [post.id, post.reactions, meId]);
  useEffect(() => {
    setReposted(!!post.reposted);
    setRpCount(post._count?.reposts || 0);
  }, [post.id, post.reposted, post._count?.reposts]);
  useEffect(() => {
    setBookmarked(!!post.bookmarked);
  }, [post.id, post.bookmarked]);
  useEffect(() => {
    return () => {
      if (clickTimer.current) window.clearTimeout(clickTimer.current);
    };
  }, []);

  // 画面に入っている間だけ再生し、外れたら止める。
  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    if (active) {
      if (v.ended) v.currentTime = 0;
      v.play().catch(() => {});
      setPaused(false);
    } else {
      v.pause();
    }
  }, [active]);

  useEffect(() => {
    const v = videoRef.current;
    if (v) v.muted = muted;
  }, [muted]);

  // タブが隠れたら止め、戻ったら続きから再生する (ユーザーが止めたものは再開しない)。
  useEffect(() => {
    const onVis = () => {
      const v = videoRef.current;
      if (!v) return;
      if (document.hidden) {
        v.pause();
      } else if (active && !paused) {
        v.play().catch(() => {});
      }
    };
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, [active, paused]);

  const togglePlayPause = useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) {
      v.play().catch(() => {});
      setPaused(false);
    } else {
      v.pause();
      setPaused(true);
    }
  }, []);

  // PostCard と同じ API でいいねする (楽観的更新＋失敗時は戻す)。
  const toggleLike = useCallback(async () => {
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
    try {
      const res = await fetch(`/api/posts/${post.id}/reaction`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ emoji: "❤️" }),
      });
      if (!res.ok) throw new Error("failed");
    } catch {
      setReactions((prev) => {
        const idx = prev.findIndex((r) => r.emoji === "❤️");
        if (idx < 0) return prev;
        const updated = [...prev];
        updated[idx] = { ...updated[idx], count: Math.max(0, updated[idx].count + (wasLiked ? 1 : -1)), reacted: wasLiked };
        return updated;
      });
    }
  }, [isLiked, post.id]);

  const toggleRepost = useCallback(async () => {
    const prev = reposted;
    setReposted(!prev);
    setRpCount((c: number) => c + (prev ? -1 : 1));
    const res = await fetch(`/api/posts/${post.id}/repost`, { method: "POST" });
    if (!res.ok) {
      setReposted(prev);
      setRpCount((c: number) => c + (prev ? 1 : -1));
    }
  }, [reposted, post.id]);

  const toggleBookmark = useCallback(async () => {
    const wasBookmarked = bookmarked;
    setBookmarked(!wasBookmarked);
    const res = await fetch(`/api/posts/${post.id}/bookmark`, { method: "POST" });
    if (!res.ok) setBookmarked(wasBookmarked);
  }, [bookmarked, post.id]);

  const share = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(postUrl);
    } catch {
      // クリップボードが使えない環境では何もしない (リンクは投稿詳細にもある)。
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  }, [postUrl]);

  // シングルタップで再生/一時停止、ダブルタップでいいね (250ms の猶予で区別)。
  const handleVideoClick = () => {
    if (clickTimer.current) window.clearTimeout(clickTimer.current);
    clickTimer.current = window.setTimeout(() => togglePlayPause(), 250);
  };
  const handleVideoDoubleClick = () => {
    if (clickTimer.current) {
      window.clearTimeout(clickTimer.current);
      clickTimer.current = null;
    }
    if (!isLiked) void toggleLike();
    setBurst((b) => b + 1);
  };

  const seek = (e: React.MouseEvent<HTMLDivElement>) => {
    const v = videoRef.current;
    const rect = e.currentTarget.getBoundingClientRect();
    const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
    if (v && v.duration) {
      v.currentTime = ratio * v.duration;
      setProgress(ratio);
    }
  };

  return (
    <div className="relative h-full snap-start snap-always select-none overflow-hidden bg-black">
      <video
        ref={videoRef}
        src={videoUrl}
        className="absolute inset-0 h-full w-full object-cover"
        playsInline
        loop
        muted
        preload={active ? "auto" : "metadata"}
        poster={meta?.posterUrl || undefined}
        onClick={handleVideoClick}
        onDoubleClick={handleVideoDoubleClick}
        onTimeUpdate={() => {
          const v = videoRef.current;
          if (v && v.duration) setProgress(v.currentTime / v.duration);
        }}
        onLoadedMetadata={(e) => {
          const d = e.currentTarget.duration;
          if (Number.isFinite(d)) setDuration(d);
        }}
      />

      {/* 一時停止中の表示 */}
      {paused && active && (
        <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center">
          <span className="rounded-full bg-black/50 p-4 text-white">
            <Play size={40} />
          </span>
        </div>
      )}

      {/* ダブルタップのハート */}
      {burst > 0 && (
        <div key={burst} className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center">
          <Heart size={96} className="animate-scale-in text-white drop-shadow-lg" fill="currentColor" />
        </div>
      )}

      {/* 右側のアクションレール: いいね・返信・リポスト・保存・共有 */}
      <div className="absolute bottom-24 right-2 z-10 flex flex-col items-center gap-5">
        <button
          type="button"
          onClick={() => void toggleLike()}
          className="flex flex-col items-center gap-1 text-white drop-shadow"
          aria-label={isLiked ? "いいねを取り消す" : "いいねする"}
        >
          <Heart size={30} className={isLiked ? "text-red-500" : "text-white"} fill={isLiked ? "currentColor" : "none"} />
          <span className="text-xs font-semibold tabular-nums [text-shadow:0_1px_2px_rgba(0,0,0,0.6)]">
            {formatCount(likeCount)}
          </span>
        </button>
        <Link
          href={`/post/${post.id}`}
          className="flex flex-col items-center gap-1 text-white drop-shadow"
          aria-label="返信を見る"
        >
          <MessageCircle size={30} />
          <span className="text-xs font-semibold tabular-nums [text-shadow:0_1px_2px_rgba(0,0,0,0.6)]">
            {formatCount(post._count?.replies || 0)}
          </span>
        </Link>
        <button
          type="button"
          onClick={() => void toggleRepost()}
          className="flex flex-col items-center gap-1 text-white drop-shadow"
          aria-label={reposted ? "リポストを取り消す" : "リポストする"}
        >
          <Repeat2 size={30} className={reposted ? "text-green-500" : "text-white"} />
          <span className="text-xs font-semibold tabular-nums [text-shadow:0_1px_2px_rgba(0,0,0,0.6)]">
            {formatCount(rpCount)}
          </span>
        </button>
        <button
          type="button"
          onClick={() => void toggleBookmark()}
          className="flex flex-col items-center gap-1 text-white drop-shadow"
          aria-label={bookmarked ? "ブックマークを外す" : "ブックマークする"}
        >
          <Bookmark size={28} className={bookmarked ? "text-yellow-400" : "text-white"} fill={bookmarked ? "currentColor" : "none"} />
          <span className="h-4 text-xs font-semibold [text-shadow:0_1px_2px_rgba(0,0,0,0.6)]">
            {bookmarked ? "保存済み" : ""}
          </span>
        </button>
        <button
          type="button"
          onClick={() => void share()}
          className="flex flex-col items-center gap-1 text-white drop-shadow"
          aria-label="リンクをコピーして共有する"
        >
          <Share2 size={28} />
          <span className="h-4 text-xs font-semibold [text-shadow:0_1px_2px_rgba(0,0,0,0.6)]">
            {copied ? "コピー済み" : ""}
          </span>
        </button>
      </div>

      {/* 左下のキャプション: 投稿者・本文・再生数 */}
      <div className="pointer-events-none absolute bottom-0 left-0 right-0 z-10 bg-gradient-to-t from-black/70 via-black/30 to-transparent px-3 pb-4 pt-16">
        <div className="pointer-events-auto flex items-center gap-2.5">
          <Link href={`/profile/${post.author?.username}`}>
            <Avatar src={post.author?.avatarUrl} name={post.author?.displayName} size={40} />
          </Link>
          <div className="min-w-0">
            <Link
              href={`/profile/${post.author?.username}`}
              className="flex items-center gap-1 truncate text-[15px] font-bold text-white"
            >
              <span className="truncate">{post.author?.displayName}</span>
              <UserBadge
                isPrivate={post.author?.isPrivate}
                isVerified={post.author?.isVerified}
                isAdmin={post.author?.isAdmin}
                size={13}
              />
            </Link>
            <div className="truncate text-xs text-white/70">
              @{post.author?.username} · <LiveTimeAgo date={post.createdAt} />
            </div>
          </div>
        </div>
        {post.content && (
          <div className="pointer-events-auto mt-2 line-clamp-3 pr-16 text-[15px] leading-snug text-white [text-shadow:0_1px_2px_rgba(0,0,0,0.6)]">
            <MentionText content={post.content} />
          </div>
        )}
        <div className="mt-1.5 flex items-center gap-3 text-xs text-white/70">
          {durationLabel && <span className="tabular-nums">{durationLabel}</span>}
          <span className="tabular-nums">{formatCount(post.viewCount || 0)}回視聴</span>
        </div>
      </div>

      {/* 下部の再生バー (タップでシーク) */}
      <div className="absolute inset-x-0 bottom-0 z-10 h-4 cursor-pointer" onClick={seek} aria-hidden="true">
        <div className="absolute inset-x-0 bottom-0 h-[3px] bg-white/25">
          <div className="h-full bg-white" style={{ width: `${Math.round(progress * 100)}%` }} />
        </div>
      </div>
    </div>
  );
}
