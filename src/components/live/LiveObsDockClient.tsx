"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { io, type Socket } from "socket.io-client";
import { BadgeCheck, Eye, Heart, Radio, UserPlus, Users } from "lucide-react";
import { formatLiveElapsed, liveNameColor } from "@/lib/liveSettings";
import { isAllowedPostImageUrl } from "@/lib/imagekitUrl";

type UserLite = {
  id: string;
  username: string;
  displayName: string | null;
  avatarUrl?: string | null;
  isVerified?: boolean;
};
type Message = { id: string; content: string; createdAt: string; user: UserLite };
type FollowEvent = {
  id: string;
  streamId: string;
  hostId: string;
  follower: UserLite;
  followerCount?: number;
  createdAt: string;
};
type DockStream = {
  id: string;
  title: string;
  status: string;
  chatEnabled: boolean;
  likeCount: number;
  viewerCount: number;
  followerCount: number;
  startedAt: string | null;
  endedAt: string | null;
  creator: UserLite;
};

const FONT_SIZES = [14, 16, 18] as const;

function Avatar({ user, streamer = false, size = 28 }: { user: UserLite; streamer?: boolean; size?: number }) {
  if (user.avatarUrl && isAllowedPostImageUrl(user.avatarUrl, { requireImageExtension: true })) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={user.avatarUrl}
        alt=""
        width={size}
        height={size}
        className={`shrink-0 rounded-full object-cover ${streamer ? "ring-2 ring-rose-500" : "ring-1 ring-white/25"}`}
        style={{ width: size, height: size }}
      />
    );
  }
  return (
    <span
      className={`flex shrink-0 items-center justify-center rounded-full text-xs font-black text-white ${streamer ? "bg-rose-600 ring-2 ring-rose-400" : "bg-neutral-600 ring-1 ring-white/25"}`}
      style={{ width: size, height: size }}
    >
      {(user.displayName || user.username).slice(0, 1)}
    </span>
  );
}

// OBSカスタムブラウザドック専用の読み取り専用チャット。
// ナビなし・暗い背景・細い幅でも読める表示。送信欄は付けない。
// 経過時間だけを小さな子コンポーネントに閉じ込める。
// 以前はドック全体を毎秒再描画していた（チャット一覧・アラートまで再描画）。
// 裏のタブではタイマーを止め、表示に戻ったときだけ更新する。
function DockElapsed({ startedAt }: { startedAt: string | null }) {
  // ゲート用の型修正 (2本目): now / setNow の宣言が抜けていた (TS2304)。
  // 経過時間の表示にだけ使う state。1 秒ごとに更新し、裏タブでは止める。
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const tick = () => { if (!document.hidden) setNow(Date.now()); };
    const timer = window.setInterval(tick, 1000);
    const onVisibility = () => tick();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);
  return <span className="tabular-nums">{formatLiveElapsed(startedAt, now)}</span>;
}

export default function LiveObsDockClient({ streamId }: { streamId: string }) {
  const [stream, setStream] = useState<DockStream | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [follows, setFollows] = useState<FollowEvent[]>([]);
  const [alertQueue, setAlertQueue] = useState<FollowEvent[]>([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [fontSize, setFontSize] = useState<number>(16);
  const [newCount, setNewCount] = useState(0);
  const [connected, setConnected] = useState(false);

  const tokenRef = useRef<string | null>(null);
  const lastMessageAtRef = useRef<string | null>(null);
  const seenFollowIdsRef = useRef<Set<string>>(new Set());
  const initialLoadedRef = useRef(false);
  const stoppedRef = useRef(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const pinnedRef = useRef(true);
  const pollCountRef = useRef(0);
  const pollInFlightRef = useRef(false);
  const socketRef = useRef<Socket | null>(null);
  const connectedRef = useRef(false);

  useEffect(() => {
    const saved = Number(window.localStorage.getItem("xcord-live-dock-font-size"));
    if ((FONT_SIZES as readonly number[]).includes(saved)) setFontSize(saved);
  }, []);

  const scrollToBottom = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    pinnedRef.current = true;
    setNewCount(0);
  }, []);

  const load = useCallback(async (fullSync: boolean) => {
    if (stoppedRef.current || pollInFlightRef.current) return;
    pollInFlightRef.current = true;
    try {
    if (!tokenRef.current) {
      tokenRef.current = new URLSearchParams(window.location.search).get("token");
    }
    const token = tokenRef.current;
    if (!token) {
      stoppedRef.current = true;
      setLoading(false);
      setError("ドックURLが正しくありません。配信者画面から新しいURLをコピーしてください。");
      return;
    }
    const params = new URLSearchParams({ token });
    if (!fullSync && lastMessageAtRef.current) params.set("after", lastMessageAtRef.current);
    const res = await fetch(`/api/live/rooms/${encodeURIComponent(streamId)}/dock?${params.toString()}`, {
      cache: "no-store",
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (res.status === 401 || res.status === 403 || res.status === 404 || res.status === 410) {
        stoppedRef.current = true;
      }
      throw new Error(data.error || "チャットを取得できませんでした");
    }

    setStream(data.stream);
    const incomingMessages: Message[] = Array.isArray(data.messages) ? data.messages : [];
    const incomingFollows: FollowEvent[] = Array.isArray(data.follows) ? data.follows : [];

    if (fullSync || !initialLoadedRef.current) {
      const el = scrollRef.current;
      const beforeHeight = el?.scrollHeight ?? 0;
      const beforeTop = el?.scrollTop ?? 0;
      setMessages((prev) => {
        // 取得中にソケットで届いた分 (取得結果より新しいもの) は残す。
        // 削除反映は incoming 側が正で、次回再同期でも揃う。
        const incomingIds = new Set(incomingMessages.map((m) => m.id));
        const latestIncomingAt = incomingMessages[incomingMessages.length - 1]?.createdAt ?? "";
        const arrivedDuringFetch = prev.filter(
          (m) => !incomingIds.has(m.id) && m.createdAt > latestIncomingAt
        );
        return [...incomingMessages, ...arrivedDuringFetch].slice(-120);
      });
      if (el && !pinnedRef.current) {
        requestAnimationFrame(() => {
          el.scrollTop = beforeTop + (el.scrollHeight - beforeHeight);
        });
      }
    } else if (incomingMessages.length > 0) {
      setMessages((prev) => {
        const known = new Set(prev.map((m) => m.id));
        const fresh = incomingMessages.filter((m) => !known.has(m.id));
        if (fresh.length === 0) return prev;
        if (!pinnedRef.current) setNewCount((count) => count + fresh.length);
        return [...prev, ...fresh].slice(-160);
      });
    }
    const latest = incomingMessages[incomingMessages.length - 1];
    if (latest) lastMessageAtRef.current = latest.createdAt;

    const freshFollows = incomingFollows.filter((event) => !seenFollowIdsRef.current.has(event.id));
    incomingFollows.forEach((event) => seenFollowIdsRef.current.add(event.id));
    setFollows((prev) => {
      const incomingIds = new Set(incomingFollows.map((event) => event.id));
      const latestIncomingAt = incomingFollows[incomingFollows.length - 1]?.createdAt ?? "";
      const arrivedDuringFetch = prev.filter(
        (event) => !incomingIds.has(event.id) && event.createdAt > latestIncomingAt
      );
      return [...incomingFollows, ...arrivedDuringFetch].slice(-10);
    });
    if (initialLoadedRef.current && freshFollows.length > 0) {
      setAlertQueue((prev) => [...prev, ...freshFollows].slice(-10));
      if (!pinnedRef.current) setNewCount((count) => count + freshFollows.length);
    }
    initialLoadedRef.current = true;
    setError("");
    setLoading(false);
    if (data.stream?.status === "ended") stoppedRef.current = true;
    } finally {
      pollInFlightRef.current = false;
    }
  }, [streamId]);

  // リアルタイム受信 (2026-12-17): ドックトークンで Socket.IO に繋ぎ、
  // チャット／削除／フォロー／いいねを即時受信する。接続中は2秒
  // ポーリングを止め、視聴者数・配信状態・取りこぼしの補正
  // だけ30秒ごとの再同期で行う。切断中のみ従来の2秒ポーリングに
  // フォールバックし、再接続時に全体を合わせ直す。
  useEffect(() => {
    let alive = true;
    let fallbackTimer: number | null = null;
    let resyncTimer: number | null = null;
    let socket: Socket | null = null;

    const runLoad = async (fullSync: boolean) => {
      try {
        await load(fullSync);
      } catch (e) {
        if (alive) {
          setLoading(false);
          setError(e instanceof Error ? e.message : "チャットを取得できませんでした");
        }
      }
      // 終了・トークン無効で停止したらソケットも止める
      // (無効トークンで再接続を繰り返さない)。
      if (stoppedRef.current) {
        stopFallback();
        if (resyncTimer !== null) window.clearInterval(resyncTimer);
        resyncTimer = null;
        socket?.disconnect();
      }
    };
    const startFallback = () => {
      if (fallbackTimer !== null || stoppedRef.current) return;
      pollCountRef.current = 0;
      fallbackTimer = window.setInterval(() => {
        if (document.hidden || pollInFlightRef.current) return;
        pollCountRef.current += 1;
        // 削除されたコメントも反映できるよう、約30秒ごとに全体を合わせ直す。
        void runLoad(pollCountRef.current % 15 === 0);
      }, 2000);
    };
    const stopFallback = () => {
      if (fallbackTimer !== null) window.clearInterval(fallbackTimer);
      fallbackTimer = null;
    };

    void runLoad(true);

    const token = new URLSearchParams(window.location.search).get("token");
    if (token) tokenRef.current = token;
    if (!token) {
      return () => {
        alive = false;
      };
    }

    // 共有ソケット (getSocket) は使わない: ドックはセッションではなく
    // ドックトークンで認証する専用接続にする。
    socket = io(process.env.NEXT_PUBLIC_SOCKET_URL || undefined, {
      auth: { dockToken: token },
      transports: ["websocket", "polling"],
      tryAllTransports: true,
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 500,
      reconnectionDelayMax: 5000,
      timeout: 10000,
    });
    socketRef.current = socket;

    socket.on("connect", () => {
      connectedRef.current = true;
      if (alive) setConnected(true);
      stopFallback();
      // 切断中に取りこぼした分 (削除含む) を合わせ直す。
      if (initialLoadedRef.current) void runLoad(true);
    });
    const onDisconnected = () => {
      connectedRef.current = false;
      if (alive) setConnected(false);
      startFallback();
    };
    socket.on("disconnect", onDisconnected);
    socket.on("connect_error", onDisconnected);
    // 再発行で旧URLが失効した／期限切れ: REST で正式なエラー表示に寄せる。
    socket.on("live:dock-revoked", () => void runLoad(true));
    socket.on("auth:expired", () => void runLoad(true));

    socket.on("live:message", (payload: { streamId?: string; message?: Message }) => {
      const message = payload?.message;
      if (!message?.id || !message.user?.id || typeof message.content !== "string") return;
      if (payload.streamId && payload.streamId !== streamId) return;
      if (!lastMessageAtRef.current || message.createdAt > lastMessageAtRef.current) {
        lastMessageAtRef.current = message.createdAt;
      }
      setMessages((prev) => {
        if (prev.some((m) => m.id === message.id)) return prev;
        if (!pinnedRef.current) setNewCount((count) => count + 1);
        return [...prev, message].slice(-160);
      });
    });
    socket.on("live:message-deleted", (payload: { streamId?: string; messageId?: string }) => {
      if (!payload?.messageId) return;
      if (payload.streamId && payload.streamId !== streamId) return;
      setMessages((prev) => prev.filter((m) => m.id !== payload.messageId));
    });
    socket.on("live:follow", (event: FollowEvent) => {
      if (!event?.id || event.streamId !== streamId || !event.follower?.id) return;
      if (seenFollowIdsRef.current.has(event.id)) return;
      seenFollowIdsRef.current.add(event.id);
      setFollows((prev) => [...prev, event].slice(-10));
      if (typeof event.followerCount === "number") {
        setStream((prev) => (prev ? { ...prev, followerCount: event.followerCount as number } : prev));
      }
      if (initialLoadedRef.current) {
        setAlertQueue((prev) => [...prev, event].slice(-10));
        if (!pinnedRef.current) setNewCount((count) => count + 1);
      }
    });
    socket.on("live:like", (payload: { streamId?: string; likeCount?: number }) => {
      if (typeof payload?.likeCount !== "number") return;
      if (payload.streamId && payload.streamId !== streamId) return;
      setStream((prev) => (prev ? { ...prev, likeCount: payload.likeCount as number } : prev));
    });

    // 接続できるまでは従来通り2秒ポーリングで表示を止めない。
    startFallback();
    resyncTimer = window.setInterval(() => {
      if (document.hidden) return;
      if (connectedRef.current && !stoppedRef.current) void runLoad(true);
    }, 30_000);

    return () => {
      alive = false;
      stopFallback();
      if (resyncTimer !== null) window.clearInterval(resyncTimer);
      socket?.disconnect();
      if (socketRef.current === socket) socketRef.current = null;
      connectedRef.current = false;
    };
  }, [load, streamId]);

  useEffect(() => {
    if (pinnedRef.current) {
      requestAnimationFrame(() => scrollToBottom());
    }
  }, [messages, follows, scrollToBottom]);

  useEffect(() => {
    if (alertQueue.length === 0) return;
    const timer = window.setTimeout(() => setAlertQueue((prev) => prev.slice(1)), 6000);
    return () => window.clearTimeout(timer);
  }, [alertQueue]);

  const items = useMemo(
    () =>
      [
        ...messages.map((message) => ({ kind: "message" as const, at: message.createdAt, message })),
        ...follows.map((event) => ({ kind: "follow" as const, at: event.createdAt, event })),
      ].sort((a, b) => a.at.localeCompare(b.at)),
    [messages, follows]
  );
  const currentAlert = alertQueue[0] || null;
  const recentFollows = [...follows].reverse().slice(0, 3);

  return (
    <main className="flex h-dvh min-h-0 flex-col bg-[#0b0f17] text-white">
      <style>{`
        @keyframes liveDockFollowPop {
          0% { opacity: 0; transform: translateY(-10px) scale(.96); }
          14% { opacity: 1; transform: translateY(0) scale(1.02); }
          22% { transform: translateY(0) scale(1); }
          88% { opacity: 1; }
          100% { opacity: 0; transform: translateY(-4px) scale(.99); }
        }
        .live-dock-follow-alert { animation: liveDockFollowPop 6s ease both; }
        @media (prefers-reduced-motion: reduce) {
          .live-dock-follow-alert { animation: none; }
        }
      `}</style>

      <header className="shrink-0 border-b border-white/15 bg-white/[0.04] px-3 py-2.5">
        <div className="flex items-center gap-2">
          {stream?.status === "live" ? (
            <span className="inline-flex shrink-0 items-center gap-1 rounded bg-rose-600 px-2 py-0.5 text-[11px] font-black tracking-wide">
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-white" />
              LIVE
            </span>
          ) : (
            <span className="shrink-0 rounded bg-white/15 px-2 py-0.5 text-[11px] font-black text-white/85">
              {stream?.status === "starting" ? "まもなく開始" : stream?.status === "ended" ? "終了" : "チャット"}
            </span>
          )}
          <h1 className="min-w-0 flex-1 truncate text-sm font-black">
            {stream?.title || "ライブチャット"}
          </h1>
          <span className="flex shrink-0 items-center gap-1" role="group" aria-label="文字サイズ">
            {FONT_SIZES.map((size) => (
              <button
                key={size}
                type="button"
                aria-pressed={fontSize === size}
                onClick={() => {
                  setFontSize(size);
                  window.localStorage.setItem("xcord-live-dock-font-size", String(size));
                }}
                className={`rounded-md px-1.5 py-1 text-[11px] font-black ${fontSize === size ? "bg-rose-600 text-white" : "bg-white/10 text-white/75 hover:bg-white/20"}`}
              >
                {size === 14 ? "小" : size === 16 ? "中" : "大"}
              </button>
            ))}
          </span>
        </div>
        {stream && (
          <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] font-extrabold text-white/70">
            <span className="inline-flex items-center gap-1"><Eye size={12} className="text-rose-400" />{stream.viewerCount}人</span>
            {stream.startedAt && stream.status !== "ended" && (
              <DockElapsed startedAt={stream.startedAt} />
            )}
            <span className="inline-flex items-center gap-1"><Heart size={12} className="text-rose-400" />{stream.likeCount}</span>
            <span className="inline-flex items-center gap-1"><Users size={12} className="text-rose-400" />フォロワー{stream.followerCount}人</span>
            {!stream.chatEnabled && <span className="rounded-full bg-white/15 px-2 py-px text-white/85">コメントOFF</span>}
            {!connected && stream.status !== "ended" && (
              <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/25 px-2 py-px text-amber-200">
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-amber-300" />
                再接続中
              </span>
            )}
          </div>
        )}
      </header>

      {currentAlert && (
        <div key={currentAlert.id} role="status" aria-live="polite" className="live-dock-follow-alert shrink-0 px-2.5 pt-2.5">
          <div className="flex items-center gap-2.5 rounded-xl bg-gradient-to-r from-rose-600 via-pink-600 to-indigo-600 px-3 py-2.5 shadow-xl ring-1 ring-white/60">
            <Avatar user={currentAlert.follower} size={34} />
            <p className="min-w-0 flex-1 leading-snug" style={{ textShadow: "0 1px 3px rgba(0,0,0,.55)" }}>
              <span className="flex items-center gap-1 text-sm font-black">
                <UserPlus size={15} className="shrink-0" />
                <span className="truncate">
                  {currentAlert.follower.displayName || currentAlert.follower.username}さんがフォローしました
                </span>
                {currentAlert.follower.isVerified && <BadgeCheck size={14} className="shrink-0 text-sky-200" />}
              </span>
              <span className="block truncate text-[11px] font-extrabold text-white/90">
                @{currentAlert.follower.username}
                {alertQueue.length > 1 && <>・ほか{alertQueue.length - 1}件</>}
              </span>
            </p>
          </div>
        </div>
      )}

      {recentFollows.length > 0 && (
        <section aria-label="最近のフォロー" className="shrink-0 border-b border-white/10 bg-rose-600/[0.12] px-3 py-2">
          <h2 className="flex items-center gap-1 text-[11px] font-black text-rose-200">
            <UserPlus size={12} />最近のフォロー
          </h2>
          <ul className="mt-1 space-y-1">
            {recentFollows.map((event) => (
              <li key={event.id} className="flex items-center gap-1.5 text-xs">
                <Avatar user={event.follower} size={18} />
                <span className="min-w-0 flex-1 truncate font-extrabold">
                  {event.follower.displayName || event.follower.username}
                  <span className="ml-1 font-bold text-white/50">@{event.follower.username}</span>
                </span>
                {event.follower.isVerified && <BadgeCheck size={12} className="shrink-0 text-sky-400" />}
                <span className="shrink-0 text-[10px] font-semibold text-white/45">
                  {new Date(event.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <div className="relative min-h-0 flex-1">
        <div
          ref={scrollRef}
          onScroll={(e) => {
            const el = e.currentTarget;
            pinnedRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
            if (pinnedRef.current) setNewCount(0);
          }}
          className="h-full space-y-1 overflow-y-auto px-2.5 py-2.5"
          aria-live="polite"
          style={{ fontSize }}
        >
          {items.map((item) => {
            if (item.kind === "follow") {
              const event = item.event;
              return (
                <article key={event.id} className="flex items-center gap-2 rounded-xl bg-gradient-to-r from-rose-600/35 to-indigo-600/25 px-2 py-2 ring-1 ring-rose-400/50">
                  <Avatar user={event.follower} size={28} />
                  <p className="min-w-0 flex-1 leading-snug">
                    <UserPlus size={14} className="mr-1 inline text-rose-300" />
                    <strong className="font-black text-rose-100">
                      {event.follower.displayName || event.follower.username}
                    </strong>
                    {event.follower.isVerified && <BadgeCheck size={13} className="ml-0.5 inline text-sky-400" />}
                    <span className="font-extrabold"> さんがフォローしました</span>
                    <span className="ml-1.5 text-[11px] font-semibold text-white/50">
                      {new Date(event.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                    </span>
                  </p>
                </article>
              );
            }
            const message = item.message;
            const isStreamer = stream ? message.user.id === stream.creator.id : false;
            return (
              <article key={message.id} className="flex items-start gap-2 rounded-xl px-1.5 py-1.5 hover:bg-white/[0.06]">
                <Avatar user={message.user} streamer={isStreamer} size={28} />
                <p className="min-w-0 flex-1 leading-relaxed">
                  <span className="mr-1.5 inline-flex items-center gap-1 align-middle">
                    {isStreamer && (
                      <span className="rounded bg-rose-600 px-1.5 py-px text-[10px] font-black tracking-wide">配信者</span>
                    )}
                    <strong
                      className="font-extrabold"
                      style={{
                        color: isStreamer ? "#fda4af" : liveNameColor(message.user.username),
                        textShadow: "0 1px 2px rgba(0,0,0,.8)",
                      }}
                    >
                      {message.user.displayName || message.user.username}
                    </strong>
                    {message.user.isVerified && <BadgeCheck size={14} className="text-sky-400" />}
                    <span className="text-[11px] font-semibold text-white/45">
                      {new Date(message.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                    </span>
                  </span>
                  <span className="break-words font-semibold" style={{ textShadow: "0 1px 2px rgba(0,0,0,.7)" }}>
                    {message.content}
                  </span>
                </p>
              </article>
            );
          })}

          {!loading && !error && items.length === 0 && (
            <div className="px-2 py-10 text-center">
              <Radio size={30} className="mx-auto mb-2 text-rose-400" />
              <p className="text-sm font-extrabold text-white/90">コメントはまだありません</p>
              <p className="mt-1 text-xs font-semibold text-white/55">
                {stream?.status === "starting" ? "配信が始まるとここに流れます" : "新しいコメントがここに流れます"}
              </p>
            </div>
          )}
          {loading && <p className="py-10 text-center text-sm font-extrabold text-white/75">読み込み中…</p>}
          {error && (
            <div role="alert" className="mx-1 my-4 rounded-xl bg-rose-600/20 px-4 py-4 text-center ring-1 ring-rose-400/50">
              <p className="text-sm font-extrabold text-rose-100">{error}</p>
            </div>
          )}
          {stream?.status === "ended" && !error && (
            <p className="py-4 text-center text-xs font-extrabold text-white/55">配信は終了しました</p>
          )}
        </div>

        {newCount > 0 && (
          <button
            type="button"
            onClick={scrollToBottom}
            className="absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full bg-rose-600 px-4 py-2 text-xs font-black text-white shadow-2xl ring-1 ring-white/50 transition hover:bg-rose-500"
          >
            新着{newCount}件 ↓
          </button>
        )}
      </div>
    </main>
  );
}
