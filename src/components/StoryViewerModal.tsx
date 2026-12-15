"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { X, ChevronLeft, ChevronRight, Trash2, Eye, Volume2, VolumeX } from "lucide-react";
import Avatar from "@/components/Avatar";
import {isAllowedPostImageUrl, optimizedImageUrl} from "@/lib/imagekitUrl";
import { timeAgo } from "@/lib/utils";

type StoryItem = {
  id: string;
  mediaUrl: string;
  mediaType: "image" | "video";
  caption: string | null;
  bgColor: string | null;
  createdAt: string;
  isMine: boolean;
  viewCount?: number;
};

type StoryGroup = {
  author: { id: string; username: string; displayName: string; avatarUrl: string | null };
  items: StoryItem[];
};

const IMAGE_DURATION_MS = 5000;
const QUICK_REACTIONS = ["❤️", "😂", "😮", "😢", "👏", "🔥"];

export default function StoryViewerModal({
  groups,
  startGroupIndex,
  onClose,
}: {
  groups: StoryGroup[];
  startGroupIndex: number;
  onClose: () => void;
}) {
  const [groupIndex, setGroupIndex] = useState(startGroupIndex);
  const [itemIndex, setItemIndex] = useState(0);
  const [progress, setProgress] = useState(0);
  const [paused, setPaused] = useState(false);
  const [viewers, setViewers] = useState<any[] | null>(null);
  const [showViewers, setShowViewers] = useState(false);
  // P1-1: ストーリー動画は従来 autoPlay のみで muted・controls・ミュート切替が無く、
  // 音声付き自動再生はブラウザにブロックされやすかった。既定はミュートで自動再生し、
  // タップでミュート解除する。自動再生に失敗した場合はネイティブ controls を出す。
  const [muted, setMuted] = useState(true);
  const [showControls, setShowControls] = useState(false);
  // duration が NaN / 無限 (ライブ・破損メタデータ等) の場合は進捗が進まないため、
  // 15 秒のフォールバックタイマーで次へ進む。
  const [videoUnbounded, setVideoUnbounded] = useState(false);
  const FALLBACK_VIDEO_MS = 15000;
  const rafRef = useRef<number | null>(null);
  const startRef = useRef<number>(0);
  const elapsedRef = useRef<number>(0);
  const videoRef = useRef<HTMLVideoElement>(null);

  const group = groups[groupIndex];
  const item = group?.items[itemIndex];
  // C1 (2026-11-19): 修正前に保存された外部ホストのストーリー画像・動画は表示しない。
  // 生 URL を <img>/<video> に入れると閲覧者の IP・UA・閲覧時刻がそのホストへ
  // 漏れる (トラッキングピクセル)。不許可の場合はテキストストーリー扱いに落とす
  // (caption 付きグラデーション表示になる)。
  const mediaUrl = item?.mediaUrl && isAllowedPostImageUrl(item.mediaUrl) ? item.mediaUrl : null;

  const goNextItem = useCallback(() => {
    setShowViewers(false);
    setViewers(null);
    if (!group) return;
    if (itemIndex < group.items.length - 1) {
      setItemIndex((i) => i + 1);
    } else if (groupIndex < groups.length - 1) {
      setGroupIndex((g) => g + 1);
      setItemIndex(0);
    } else {
      onClose();
    }
  }, [group, itemIndex, groupIndex, groups.length, onClose]);

  const goPrevItem = useCallback(() => {
    setShowViewers(false);
    setViewers(null);
    if (itemIndex > 0) {
      setItemIndex((i) => i - 1);
    } else if (groupIndex > 0) {
      const prevGroup = groups[groupIndex - 1];
      setGroupIndex((g) => g - 1);
      setItemIndex(Math.max(0, prevGroup.items.length - 1));
    }
  }, [itemIndex, groupIndex, groups]);

  // 既読登録(GET呼び出しで自動的に記録される。?markViewed=1 付きの明示的な読み込みのみ)
  useEffect(() => {
    if (!item) return;
    fetch(`/api/stories/${item.id}?markViewed=1`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (data?.isMine && Array.isArray(data.viewers)) setViewers(data.viewers);
      })
      .catch(() => {});
  }, [item?.id]);

  // アイテムが変わったら動画の状態を初期化する (前の動画のミュート解除・
  // controls フォールバック・NaN 判定を引き継がない)。
  useEffect(() => {
    setMuted(true);
    setShowControls(false);
    setVideoUnbounded(false);
  }, [item?.id]);

  // 進捗タイマー(画像は固定5秒、動画は再生時間に追従)
  useEffect(() => {
    if (!item || paused || showViewers) return;
    if (item.mediaType === "video") return; // 動画は onTimeUpdate 側で進捗を更新
    elapsedRef.current = 0;
    setProgress(0);
    startRef.current = performance.now();
    const tick = (now: number) => {
      const elapsed = elapsedRef.current + (now - startRef.current);
      const pct = Math.min(100, (elapsed / IMAGE_DURATION_MS) * 100);
      setProgress(pct);
      if (pct >= 100) {
        goNextItem();
        return;
      }
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      elapsedRef.current += performance.now() - startRef.current;
    };
  }, [item?.id, paused, showViewers, goNextItem]);

  // duration が読めない動画 (NaN / 無限) は onTimeUpdate が進まないため、
  // 画像と同じ 15 秒のタイマーで次へ進む。有限の duration が取れた動画は
  // onTimeUpdate 側で進捗を更新する (この effect は何もしない)。
  useEffect(() => {
    if (!item || item.mediaType !== "video" || !videoUnbounded || paused || showViewers) return;
    elapsedRef.current = 0;
    setProgress(0);
    startRef.current = performance.now();
    const tick = (now: number) => {
      const elapsed = elapsedRef.current + (now - startRef.current);
      const pct = Math.min(100, (elapsed / FALLBACK_VIDEO_MS) * 100);
      setProgress(pct);
      if (pct >= 100) {
        goNextItem();
        return;
      }
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      elapsedRef.current += performance.now() - startRef.current;
    };
  }, [item?.id, videoUnbounded, paused, showViewers, goNextItem]);

  useEffect(() => {
    if (paused && videoRef.current) videoRef.current.pause();
    else if (!paused && videoRef.current) videoRef.current.play().catch(() => setShowControls(true));
  }, [paused]);

  // ミュート解除時は音声付き再生を試みる。ブラウザにブロックされた場合は
  // controls フォールバックを出し、ユーザーが再生ボタンを押せるようにする。
  const toggleMute = () => {
    const next = !muted;
    setMuted(next);
    if (!next && videoRef.current) {
      videoRef.current.play().catch(() => setShowControls(true));
    }
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      if (e.key === "ArrowRight") goNextItem();
      if (e.key === "ArrowLeft") goPrevItem();
    };
    window.addEventListener("keydown", onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = prevOverflow;
    };
  }, [onClose, goNextItem, goPrevItem]);

  const react = async (emoji: string) => {
    if (!item) return;
    await fetch(`/api/stories/${item.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reaction: emoji }),
    }).catch(() => {});
  };

  const remove = async () => {
    if (!item || !confirm("このストーリーを削除しますか?")) return;
    await fetch(`/api/stories/${item.id}`, { method: "DELETE" }).catch(() => {});
    goNextItem();
  };

  if (typeof document === "undefined" || !group || !item) return null;

  return createPortal(
    <div className="fixed inset-0 bg-black z-[100] flex items-center justify-center select-none">
      <div className="relative w-full h-full sm:w-[420px] sm:h-[92vh] sm:rounded-2xl overflow-hidden bg-neutral-900">
        {/* progress bars */}
        <div className="absolute top-2 left-2 right-2 flex gap-1 z-20">
          {group.items.map((it, i) => (
            <div key={it.id} className="flex-1 h-[3px] rounded-full bg-white/30 overflow-hidden">
              <div
                className="h-full bg-white"
                style={{
                  width: i < itemIndex ? "100%" : i === itemIndex ? `${progress}%` : "0%",
                  transition: i === itemIndex ? "none" : "width .15s",
                }}
              />
            </div>
          ))}
        </div>

        {/* header */}
        <div className="absolute top-6 left-2 right-2 flex items-center gap-2 z-20">
          <Avatar src={group.author.avatarUrl} name={group.author.displayName} size={32} />
          <div className="min-w-0 flex-1">
            <div className="text-white text-sm font-semibold truncate">{group.author.displayName}</div>
            <div className="text-white/70 text-[11px]">{timeAgo(item.createdAt)}</div>
          </div>
          {item.isMine && (
            <button onClick={remove} className="text-white/80 hover:text-white p-1.5" title="削除">
              <Trash2 size={18} />
            </button>
          )}
          <button onClick={onClose} className="text-white/80 hover:text-white p-1.5" title="閉じる">
            <X size={22} />
          </button>
        </div>

        {/* media */}
        <div
          className="w-full h-full flex items-center justify-center"
          onMouseDown={() => setPaused(true)}
          onMouseUp={() => setPaused(false)}
          onTouchStart={() => setPaused(true)}
          onTouchEnd={() => setPaused(false)}
          onMouseLeave={() => setPaused(false)}
        >
          {mediaUrl ? (
            item.mediaType === "video" ? (
              <video
                ref={videoRef}
                src={mediaUrl}
                className="max-w-full max-h-full object-contain"
                autoPlay
                playsInline
                muted={muted}
                controls={showControls}
                onLoadedMetadata={(e) => {
                  // duration が NaN / 無限の場合はフォールバックタイマーに任せる
                  setVideoUnbounded(!Number.isFinite(e.currentTarget.duration));
                }}
                onTimeUpdate={(e) => {
                  const v = e.currentTarget;
                  if (Number.isFinite(v.duration) && v.duration > 0) setProgress((v.currentTime / v.duration) * 100);
                }}
                onEnded={goNextItem}
              />
            ) : (
              <img src={optimizedImageUrl(mediaUrl, 1600)} className="max-w-full max-h-full object-contain" alt="" draggable={false} />
            )
          ) : (
            <div
              className="w-full h-full flex overflow-y-auto overscroll-contain p-8"
              style={{ background: item.bgColor || "linear-gradient(135deg,#5865F2,#3BA55D)" }}
            >
              <p className="text-white text-2xl font-bold text-center whitespace-pre-wrap break-words m-auto">{item.caption}</p>
            </div>
          )}
        </div>
        {mediaUrl && item.caption && (
          <div className="absolute bottom-16 left-3 right-3 z-20 max-h-[40%] overflow-y-auto overscroll-contain">
            <p className="text-white text-sm bg-black/40 rounded-xl px-3 py-2 inline-block">{item.caption}</p>
          </div>
        )}

        {/* tap zones */}
        <button aria-label="前へ" onClick={goPrevItem} className="absolute left-0 top-0 h-full w-1/3 z-10" />
        <button aria-label="次へ" onClick={goNextItem} className="absolute right-0 top-0 h-full w-1/3 z-10" />

        {/* nav arrows (desktop) */}
        {groupIndex > 0 && (
          <button
            onClick={(e) => { e.stopPropagation(); goPrevItem(); }}
            className="hidden sm:flex absolute -left-12 top-1/2 -translate-y-1/2 text-white/80 hover:text-white p-2 z-20"
          >
            <ChevronLeft size={28} />
          </button>
        )}
        {groupIndex < groups.length - 1 && (
          <button
            onClick={(e) => { e.stopPropagation(); goNextItem(); }}
            className="hidden sm:flex absolute -right-12 top-1/2 -translate-y-1/2 text-white/80 hover:text-white p-2 z-20"
          >
            <ChevronRight size={28} />
          </button>
        )}

        {/* footer */}
        <div className="absolute bottom-3 left-3 right-3 flex items-center gap-2 z-20">
          {item.mediaType === "video" && (
            <button
              onClick={(e) => { e.stopPropagation(); toggleMute(); }}
              className="flex items-center gap-1.5 text-white/90 text-xs bg-black/40 hover:bg-black/60 rounded-full px-3 py-1.5 shrink-0"
              title={muted ? "ミュート解除" : "ミュート"}
              aria-label={muted ? "ミュート解除" : "ミュート"}
            >
              {muted ? <VolumeX size={14} /> : <Volume2 size={14} />}
              {muted ? "ミュート中" : "音声オン"}
            </button>
          )}
          {item.isMine ? (
            <button
              onClick={(e) => { e.stopPropagation(); setPaused(true); setShowViewers((v) => !v); }}
              className="flex items-center gap-1.5 text-white/90 text-xs bg-black/40 rounded-full px-3 py-1.5"
            >
              <Eye size={14} /> {item.viewCount ?? viewers?.length ?? 0}人が既読
            </button>
          ) : (
            <div className="flex gap-1.5">
              {QUICK_REACTIONS.map((emoji) => (
                <button
                  key={emoji}
                  onClick={(e) => { e.stopPropagation(); react(emoji); }}
                  className="text-lg bg-black/30 hover:bg-black/50 rounded-full w-8 h-8 flex items-center justify-center transition-colors"
                >
                  {emoji}
                </button>
              ))}
            </div>
          )}
        </div>

        {showViewers && item.isMine && (
          <div
            className="absolute bottom-0 left-0 right-0 max-h-[50%] bg-neutral-900/95 rounded-t-2xl z-30 overflow-y-auto p-3"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between mb-2">
              <span className="text-white font-bold text-sm">既読({viewers?.length ?? 0})</span>
              <button onClick={() => { setShowViewers(false); setPaused(false); }} className="text-white/70"><X size={18} /></button>
            </div>
            {(viewers || []).map((v) => (
              <div key={v.id} className="flex items-center gap-2 py-1.5">
                <Avatar src={v.avatarUrl} name={v.displayName} size={28} />
                <span className="text-white text-sm truncate flex-1">{v.displayName}</span>
                {v.reaction && <span className="text-base">{v.reaction}</span>}
              </div>
            ))}
            {viewers?.length === 0 && <p className="text-white/50 text-xs py-2">まだ誰も見ていません</p>}
          </div>
        )}
      </div>
    </div>,
    document.body
  );
}
