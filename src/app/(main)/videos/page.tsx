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
import { isAllowedPostImageUrl } from "@/lib/imagekitUrl";
import { findAttachmentMeta } from "@/lib/videoLimits";
import { formatCount } from "@/lib/utils";
import { getSocket } from "@/lib/socket";

// 2026-11-23 0341 #9: !r.ok 時に throw する (従来は { error } を空配列化し、
// 429 でも「まだ動画がありません」と誤表示されていた)。
const fetcher = async (url: string) => {
  const r = await fetch(url);
  if (!r.ok) {
    const err: any = new Error(`読み込みに失敗しました (${r.status})`);
    err.status = r.status;
    throw err;
  }
  return r.json();
};
const PAGE_SIZE = 50;

// ショート動画フィード (TikTok / Reels / Shorts 風)。
// 動画付き投稿だけを集めた全画面・縦スワイプのフィード。1画面1動画、
// 見えている動画だけ自動再生 (IntersectionObserver)、右側にいいね・
// 返信・リポスト・保存・共有を並べる。取得はホームと同じ複合カーソル
// (createdAt, id) の時系列で、GET /api/posts?scope=video を使う。
// レスポンスは他の投稿スコープと同じ投稿配列の形を想定している。
// 196P: ユーザーの投稿動画を優先して先に流し、そのあと任天堂公式の
// 動画 (下の OFFICIAL_VIDEOS、xcord 内に .b64 で置いたもの) を流す。
// ユーザーの動画が無いときも公式動画が流れる (空表示にはならない)。

// 任天堂公式動画 (196P)。YouTube は学校の PC でブロックされるため、
// YouTube の iframe / リンクは使わない。公式動画をダウンロードして
// 480p・H.264・30秒 (1本だけ20秒) のクリップに圧縮し、ファイターの
// レンダー絵と同じ方式で base64 テキスト化して
// public/official-videos/<file>.mp4.b64 に置いた (GitHub への push は
// バイナリを送れないため)。再生時は fetch で読んで Blob URL にする。
// ユーザーの動画は ImageKit にあるが、公式動画はこの方式で xcord 内に
// きちんと入れてある (学校の PC でも同じオリジンから流れる)。
// ダウンロード元はすべて任天堂公式チャンネルのスマブラ SP 関連動画。
// 存在確認: 各 ID は oEmbed (200 返却) + 複数のニュースサイトの埋め込み
// で確認済み。oEmbed 404 だった BnpmjTMI12c、403 で確認不能だった
// 67FScDvuvwo は除外した。表示タイトルは日本語の要約。
// 容量: 6本合計 10.5MB (base64 で 14.0MB)。1ファイルは最大 3.1MB で、
// push 時の 3.7MB 制限に収まる。残りの確認済み ID (概要トレーラー、
// 灯火の星、スティーブ、ホムラ/ヒカリ、カズヤ/ソラのつかいかた等) は
// 容量の都合で今回は入れていない (レポート参照)。
type OfficialVideo = { file: string; title: string; channel: string };
const OFFICIAL_VIDEOS: OfficialVideo[] = [
  { file: "Jqhp4M1lMTw.mp4", title: "【スマブラSP】最後のカギ", channel: "任天堂" },
  { file: "cCMErUyCCNc.mp4", title: "【スマブラSP】片翼の天使", channel: "任天堂" },
  { file: "m7d146mieqI.mp4", title: "【スマブラSP】ジョーカー参戦", channel: "任天堂" },
  { file: "Ov6joiImNPk.mp4", title: "【スマブラSP】テリー参戦", channel: "任天堂" },
  { file: "T-v88jEmkYM.mp4", title: "【スマブラSP】リドリー参戦", channel: "任天堂" },
  { file: "hkTzHcHTcME.mp4", title: "大乱闘スマッシュブラザーズ SPECIAL 新トレーラー", channel: "任天堂" },
];

// フィードの1項目。ユーザーの投稿動画か、公式動画 (xcord 内の .b64) か。
type FeedItem =
  | { kind: "post"; key: string; post: any; videoUrl: string }
  | { kind: "official"; key: string; video: OfficialVideo };

function formatDuration(sec: number | null | undefined): string | null {
  if (sec === null || sec === undefined || !Number.isFinite(sec) || sec < 0) return null;
  const s = Math.round(sec);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

// 投稿の添付から最初の動画 URL を抜く。動画が無ければ null。
// C1 (2026-11-19): 修正前に保存された外部ホストの動画は流さない
// (<video> の自動読み込みで閲覧者の IP・UA がそのホストへ漏れるため)。
function videoUrlOf(post: any): string | null {
  const urls: string[] = post.images?.length ? post.images : post.imageUrl ? [post.imageUrl] : [];
  return urls.find((u) => getAttachmentKind(u) === "video" && isAllowedPostImageUrl(u)) ?? null;
}

export default function VideosPage() {
  const { data: session } = useSession();
  const meId = session?.user?.id;
  const [posts, setPosts] = useState<any[] | null>(null);
  const [loadError, setLoadError] = useState(false);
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

  // フィード: ユーザーの投稿動画を優先して先に流し、そのあと公式動画。
  const userItems: FeedItem[] = videoPosts.map((p: any) => ({
    kind: "post",
    key: `post:${p.id}`,
    post: p,
    videoUrl: videoUrlOf(p)!,
  }));
  const feedItems: FeedItem[] = [
    ...userItems,
    ...OFFICIAL_VIDEOS.map((v) => ({ kind: "official" as const, key: `official:${v.file}`, video: v })),
  ];
  const userCount = userItems.length;

  const loadMore = useCallback(async () => {
    if (loadingMore || !hasMore) return;
    if (!cursor) return;
    setLoadingMore(true);
    try {
      const data = await fetcher(
        `/api/posts?scope=video&cursor=${encodeURIComponent(cursor)}${cursorId ? `&cursorId=${encodeURIComponent(cursorId)}` : ""}`
      );
      // 2026-11-23 0341 #4: video スコープは { posts, hasMore, nextCursor,
      // nextCursorId } を返す (サーバー駆動の hasMore)。旧形式の配列も両対応する。
      const list = Array.isArray(data) ? data : (data?.posts ?? []);
      setPosts((prev) => {
        const existing = new Set((prev || []).map((p: any) => p.id));
        return [...(prev || []), ...list.filter((p: any) => !existing.has(p.id))];
      });
      if (!Array.isArray(data) && data?.nextCursor) {
        setCursor(data.nextCursor);
        setCursorId(data.nextCursorId ?? null);
      } else {
        setCursor(list.length > 0 ? list[list.length - 1].createdAt : cursor);
        setCursorId(list.length > 0 ? list[list.length - 1].id : cursorId);
      }
      setHasMore(!Array.isArray(data) && typeof data?.hasMore === "boolean" ? data.hasMore : list.length >= PAGE_SIZE);
    } catch {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "続きの動画を読み込めませんでした", kind: "discord" } }));
    } finally {
      setLoadingMore(false);
    }
  }, [cursor, cursorId, hasMore, loadingMore]);

  // 2026-11-23 0341 #9: 初回取得に try/catch を付け、失敗時はエラー表示＋
  // 再試行ボタンを出す (従来は通信失敗で「読み込み中...」のまま固まった)。
  const loadFirstPage = useCallback(async () => {
    setLoadError(false);
    try {
      const data = await fetcher("/api/posts?scope=video");
      const list = Array.isArray(data) ? data : (data?.posts ?? []);
      setPosts(list);
      if (!Array.isArray(data) && data?.nextCursor) {
        setCursor(data.nextCursor);
        setCursorId(data.nextCursorId ?? null);
      } else {
        setCursor(list.length > 0 ? list[list.length - 1].createdAt : null);
        setCursorId(list.length > 0 ? list[list.length - 1].id : null);
      }
      setHasMore(!Array.isArray(data) && typeof data?.hasMore === "boolean" ? data.hasMore : list.length >= PAGE_SIZE);
    } catch {
      setLoadError(true);
      setPosts([]);
    }
  }, []);
  useEffect(() => {
    let cancelled = false;
    (async () => {
      if (cancelled) return;
      await loadFirstPage();
    })();
    return () => {
      cancelled = true;
    };
  }, [loadFirstPage]);

  // 2026-11-23 19:41 #6: 他所での削除をライブ反映する (従来はソケット
  // 購読が無く、削除された動画がフィードに残り続けた)。
  useEffect(() => {
    const s = getSocket();
    const onDeleted = (payload: any) => {
      const deletedId = typeof payload === "string" ? payload : payload?.postId;
      if (!deletedId) return;
      setPosts((prev) => (prev || []).filter((p: any) => p.id !== deletedId));
    };
    s.on("post:deleted", onDeleted);
    return () => {
      s.off("post:deleted", onDeleted);
    };
  }, []);

  // ユーザー投稿の末尾に近づいたら次のページを足す (公式動画の区間では足さない)。
  useEffect(() => {
    if (userCount > 0 && activeIndex >= userCount - 3 && activeIndex < userCount) loadMore();
  }, [activeIndex, userCount, loadMore]);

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
  }, [feedItems.length]);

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
        goTo(Math.min(activeIndex + 1, feedItems.length - 1));
      } else if (e.key === "ArrowUp" || e.key === "k") {
        e.preventDefault();
        goTo(Math.max(activeIndex - 1, 0));
      } else if (e.key === "m") {
        setMuted((m) => !m);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [activeIndex, feedItems.length, goTo]);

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
      ) : loadError ? (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
          <div className="text-base font-bold text-white">動画を読み込めませんでした</div>
          <div className="text-sm text-white/60">通信状態を確認して、もう一度お試しください</div>
          <button onClick={() => void loadFirstPage()} className="mt-2 rounded-full bg-white px-5 py-2 text-sm font-bold text-black press-scale">
            再試行
          </button>
        </div>
      ) : (
        <div ref={scrollRef} className="no-scrollbar min-h-0 flex-1 snap-y snap-mandatory overflow-y-auto">
          {feedItems.map((item, i) => (
            <div
              key={item.key}
              ref={(el) => {
                itemRefs.current[i] = el;
              }}
              data-index={i}
              className="h-full"
            >
              {item.kind === "post" ? (
                <VideoItem post={item.post} videoUrl={item.videoUrl} active={i === activeIndex} muted={muted} meId={meId} />
              ) : (
                <OfficialVideoItem video={item.video} active={i === activeIndex} muted={muted} />
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ---- 公式動画アイテム (196P) ----
// public/official-videos/<file>.mp4.b64 を fetch して Blob URL にし、
// ユーザーの投稿動画と同じネイティブ <video> で流す。YouTube は使わない
// (学校の PC でブロックされるため)。モジュールレベルの Map で Blob URL
// をキャッシュし、再訪時は再取得しない。表示されて (active) 初めて読む
// (一覧表示時に全本を先読みしないため)。
const OFFICIAL_BLOB_URLS = new Map<string, string>();
const OFFICIAL_BLOB_FAILED = new Set<string>();

function OfficialVideoItem({
  video,
  active,
  muted,
}: {
  video: OfficialVideo;
  active: boolean;
  muted: boolean;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [src, setSrc] = useState<string | null>(() => OFFICIAL_BLOB_URLS.get(video.file) ?? null);
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(false);
  // 2026-11-26 1141 #6: 再試行用のカウンタ。effect の依存配列に入れ、
  // 増やすことで再取得を走らせる (FAILED から消しただけでは effect が
  // 再走しないため)。
  const [retryCount, setRetryCount] = useState(0);
  const [paused, setPaused] = useState(false);
  const [progress, setProgress] = useState(0);
  const [duration, setDuration] = useState<number | null>(null);
  const durationLabel = formatDuration(duration);

  // 画面に入ったときだけ .b64 を読む。
  useEffect(() => {
    if (!active || src || OFFICIAL_BLOB_FAILED.has(video.file)) return;
    const cached = OFFICIAL_BLOB_URLS.get(video.file);
    if (cached) {
      setSrc(cached);
      return;
    }
    let cancelled = false;
    setLoading(true);
    (async () => {
      try {
        const r = await fetch(`/official-videos/${video.file}.b64`);
        if (!r.ok) throw new Error("official video not found");
        const b64 = (await r.text()).trim();
        const bin = atob(b64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        const url = URL.createObjectURL(new Blob([bytes], { type: "video/mp4" }));
        OFFICIAL_BLOB_URLS.set(video.file, url);
        if (!cancelled) {
          setSrc(url);
          setLoading(false);
        }
      } catch {
        OFFICIAL_BLOB_FAILED.add(video.file);
        if (!cancelled) {
          setFailed(true);
          setLoading(false);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [active, video.file, src, retryCount]);

  // 2026-11-26 1141 #6: 失敗表示の「再試行」ボタン用。FAILED から消し、
  // failed を戻して effect を再走させる (再試行中は loading 表示が出る)。
  // キャッシュ済み Blob URL がある場合は effect が再 fetch せずに使う
  // (既存の挙動はそのまま)。
  const retryLoad = () => {
    OFFICIAL_BLOB_FAILED.delete(video.file);
    setFailed(false);
    setRetryCount((c) => c + 1);
  };

  // 画面に入っている間だけ再生し、外れたら止める。
  useEffect(() => {
    const v = videoRef.current;
    if (!v || !src) return;
    if (active) {
      if (v.ended) v.currentTime = 0;
      v.play().catch(() => {});
      setPaused(false);
    } else {
      v.pause();
    }
  }, [active, src]);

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
      {src ? (
        <video
          ref={videoRef}
          src={src}
          className="absolute inset-0 h-full w-full object-cover"
          playsInline
          loop
          muted
          preload="auto"
          onClick={togglePlayPause}
          onTimeUpdate={() => {
            const v = videoRef.current;
            if (v && v.duration) setProgress(v.currentTime / v.duration);
          }}
          onLoadedMetadata={(e) => {
            const d = e.currentTarget.duration;
            if (Number.isFinite(d)) setDuration(d);
          }}
        />
      ) : (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-black px-6 text-center">
          {failed ? (
            <span className="flex flex-col items-center gap-3">
              <span className="text-sm text-white/60">動画を読み込めませんでした</span>
              <button
                type="button"
                onClick={retryLoad}
                className="rounded-full border border-white/40 px-4 py-1.5 text-xs text-white hover:bg-white/10"
              >
                再試行
              </button>
            </span>
          ) : (
            <>
              <span className="rounded bg-red-600 px-1.5 py-0.5 text-[11px] font-bold text-white">公式</span>
              <span className="text-sm font-bold text-white">{video.title}</span>
              <span className="text-xs text-white/60">{loading ? "読み込み中..." : video.channel}</span>
            </>
          )}
        </div>
      )}

      {/* 一時停止中の表示 */}
      {paused && active && src && (
        <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center">
          <span className="rounded-full bg-black/50 p-4 text-white">
            <Play size={40} />
          </span>
        </div>
      )}

      {/* 左下のキャプション: 公式バッジ・チャンネル・タイトル */}
      <div className="pointer-events-none absolute bottom-0 left-0 right-0 z-10 bg-gradient-to-t from-black/70 via-black/30 to-transparent px-3 pb-4 pt-16">
        <div className="pointer-events-auto flex items-center gap-2">
          <span className="rounded bg-red-600 px-1.5 py-0.5 text-[11px] font-bold text-white">公式</span>
          <span className="text-xs font-bold text-white">{video.channel}</span>
        </div>
        <div className="pointer-events-auto mt-1.5 pr-4 text-[15px] font-bold leading-snug text-white [text-shadow:0_1px_2px_rgba(0,0,0,0.6)]">
          {video.title}
        </div>
        <div className="mt-1.5 flex items-center gap-3 text-xs text-white/70">
          {durationLabel && <span className="tabular-nums">{durationLabel}</span>}
          <span>公式トレーラー</span>
        </div>
      </div>

      {/* 下部の再生バー (タップでシーク) */}
      {src && (
        <div className="absolute inset-x-0 bottom-0 z-10 h-4 cursor-pointer" onClick={seek} aria-hidden="true">
          <div className="absolute inset-x-0 bottom-0 h-[3px] bg-white/25">
            <div className="h-full bg-white" style={{ width: `${Math.round(progress * 100)}%` }} />
          </div>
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
  // 2026-11-28 0341 #12: /videos の視聴数 (ローカル表示用)。
  // 2026-11-28 0341 #17: キャプションの展開状態。
  const [viewCount, setViewCount] = useState<number>(post.viewCount || 0);
  const viewCountedRef = useRef(false);
  const [captionExpanded, setCaptionExpanded] = useState(false);
  const clickTimer = useRef<number | null>(null);
  // 2026-11-23 1141 #15: PostCard と同じく連打ガードを付ける。
  const likeBusyRef = useRef(false);
  const repostBusyRef = useRef(false);
  const bookmarkBusyRef = useRef(false);

  const likeReaction = reactions.find((r) => r.emoji === "❤️");
  const isLiked = !!likeReaction?.reacted;
  const likeCount = likeReaction?.count || 0;
  const durationLabel = formatDuration(duration);
  const postUrl = typeof window !== "undefined" ? `${window.location.origin}/post/${post.id}` : `/post/${post.id}`;

  useEffect(() => {
    setReactions(toReactionItems(post.reactions, meId));
  }, [post.id, post.reactions, meId]);
  // 2026-11-28 0341 #12: 動画がアクティブになったら視聴を1回数える
  // (従来は詳細 GET を呼ばず、viewCount に一切加算されなかった)。
  // サーバー側の shouldCountView (同一閲覧者・同一日1回) が二重加算を防ぐ。
  // 投稿が変わったらリセットする (同じコンポーネントの使い回し対策)。
  useEffect(() => {
    viewCountedRef.current = false;
    setViewCount(post.viewCount || 0);
    setCaptionExpanded(false);
  }, [post.id]);
  useEffect(() => {
    if (!active || viewCountedRef.current) return;
    viewCountedRef.current = true;
    fetch(`/api/posts/${post.id}/view`, { method: "POST" })
      .then((r) => r.json().catch(() => ({})))
      .then((d: any) => {
        if (d?.counted) setViewCount((v) => v + 1);
      })
      .catch(() => {});
  }, [active, post.id]);
  // 2026-11-23 19:41 #6: いいね/リポスト件数のライブ更新。PostCard と
  // 同じ `post:counts` を購読する (従来は初回取得時の件数のまま固まった)。
  useEffect(() => {
    const s = getSocket();
    const onCounts = (payload: any) => {
      if (!payload || payload.postId !== post.id) return;
      if (typeof payload.reposts === "number") setRpCount(payload.reposts);
      if (typeof payload.likes === "number") {
        const likes = payload.likes;
        setReactions((prev) => {
          const idx = prev.findIndex((r) => r.emoji === "❤️");
          if (idx >= 0) {
            if (prev[idx].count === likes) return prev;
            const updated = [...prev];
            updated[idx] = { ...updated[idx], count: likes };
            return updated;
          }
          if (likes <= 0) return prev;
          return [...prev, { emoji: "❤️", count: likes, reacted: false }];
        });
      }
    };
    s.on("post:counts", onCounts);
    return () => {
      s.off("post:counts", onCounts);
    };
  }, [post.id]);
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
  // 2026-11-23 1141 #15: 失敗時は PostCard と同じく alert を出す
  // (従来は無言でロールバックだけだった)。
  const toggleLike = useCallback(async () => {
    if (likeBusyRef.current) return;
    likeBusyRef.current = true;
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
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || "いいねに失敗しました");
      }
    } catch (e: any) {
      alert(e?.message || "いいねに失敗しました");
      setReactions((prev) => {
        const idx = prev.findIndex((r) => r.emoji === "❤️");
        if (idx < 0) return prev;
        const updated = [...prev];
        updated[idx] = { ...updated[idx], count: Math.max(0, updated[idx].count + (wasLiked ? 1 : -1)), reacted: wasLiked };
        return updated;
      });
    } finally {
      likeBusyRef.current = false;
    }
  }, [isLiked, post.id]);

  const toggleRepost = useCallback(async () => {
    if (repostBusyRef.current) return;
    repostBusyRef.current = true;
    const prev = reposted;
    setReposted(!prev);
    setRpCount((c: number) => c + (prev ? -1 : 1));
    try {
      const res = await fetch(`/api/posts/${post.id}/repost`, { method: "POST" });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setReposted(prev);
        setRpCount((c: number) => c + (prev ? 1 : -1));
        alert(data.error || "リポストに失敗しました");
      }
    } catch {
      setReposted(prev);
      setRpCount((c: number) => c + (prev ? 1 : -1));
      alert("リポストに失敗しました");
    } finally {
      repostBusyRef.current = false;
    }
  }, [reposted, post.id]);

  const toggleBookmark = useCallback(async () => {
    if (bookmarkBusyRef.current) return;
    bookmarkBusyRef.current = true;
    const wasBookmarked = bookmarked;
    setBookmarked(!wasBookmarked);
    try {
      // 2026-12-15 連続スイープ 0741 #17: desired-state を送り、
      // 応答の bookmarked を正とする (PostCard と同じ)。
      const res = await fetch(`/api/posts/${post.id}/bookmark`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ bookmarked: !wasBookmarked }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setBookmarked(wasBookmarked);
        alert(data.error || "ブックマークに失敗しました");
      } else if (typeof data?.bookmarked === "boolean") {
        setBookmarked(data.bookmarked);
      }
    } catch {
      setBookmarked(wasBookmarked);
      alert("ブックマークに失敗しました");
    } finally {
      bookmarkBusyRef.current = false;
    }
  }, [bookmarked, post.id]);

  // 2026-11-23 19:41 #9: コピー成功時にだけ「コピー済み」にする
  // (従来は失敗を握りつぶして無条件で表示していた)。
  const share = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(postUrl);
    } catch {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "リンクのコピーに失敗しました", kind: "discord" } }));
      return;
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
        poster={meta?.posterUrl && isAllowedPostImageUrl(meta.posterUrl) ? meta.posterUrl : undefined}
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
          <div
            className={`pointer-events-auto mt-2 pr-16 text-[15px] leading-snug text-white [text-shadow:0_1px_2px_rgba(0,0,0,0.6)] ${captionExpanded ? "" : "line-clamp-3"} cursor-pointer`}
            onClick={(e) => {
              // 2026-11-28 0341 #17: キャプションをタップでその場で展開する
              // (従来は line-clamp-3 で切れるだけで全文を読む手段が無かった)。
              // リンクをタップしたときは遷移だけにする (展開トグルはしない)。
              if ((e.target as HTMLElement).closest("a")) return;
              setCaptionExpanded((v) => !v);
            }}
            role="button"
            aria-expanded={captionExpanded}
          >
            <MentionText content={post.content} />
          </div>
        )}
        <div className="mt-1.5 flex items-center gap-3 text-xs text-white/70">
          {durationLabel && <span className="tabular-nums">{durationLabel}</span>}
          <span className="tabular-nums">{formatCount(viewCount)}回視聴</span>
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
