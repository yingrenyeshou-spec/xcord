"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Bell, Mail, PhoneMissed, X } from "lucide-react";
import Avatar from "./Avatar";
import IncomingCallBanner from "./IncomingCallBanner";
import {
  BANNER_EVENTS,
  coalescePush,
  dismissBanner,
  getCurrentIncomingCallState,
  pruneExpired,
  requestAcceptCall,
  requestDeclineCall,
  type BannerItem,
  type BannerItemInput,
  type IncomingCallInfo,
} from "@/lib/bannerBus";
import { isRingtoneMuted, setRingtoneMuted } from "@/lib/ringtone";
import { isDnd } from "@/lib/dndState";

// 画面上部バナーの表示センター。通話バナー（最優先・常時1枚）と
// DM・通知バナー（最大3枚・新しいものが上）を同じ場所に重ねて出す。
// 配置は2か所：
// - placement="app": (main) レイアウト直下。通常画面用。フルスクリーン中は描画しない
//   （フルスクリーン要素の外側はブラウザが表示しないため）。
// - placement="fullscreen": ファイター/クリッカーのフルスクリーン用ラッパー内。
//   フルスクリーン中で、かつホストがフルスクリーン要素の中にある時だけ描画する。
// 両方が同時に描画されることはない（app 側はフルスクリーン時に止まる）。
export default function TopBannerCenter({ placement }: { placement: "app" | "fullscreen" }) {
  const router = useRouter();
  const hostRef = useRef<HTMLDivElement>(null);
  // 2026-12-13 連続スイープ 2141 #50: 後発マウント（着信中のフルスクリーン
  // 入り等）でも着信を取りこぼさないよう、bannerBus の現在着信を初期値にする。
  const [initialCall] = useState(() => getCurrentIncomingCallState());
  const [call, setCall] = useState<IncomingCallInfo | null>(initialCall?.info ?? null);
  const callRef = useRef(call);
  callRef.current = call;
  const [callStartedAt, setCallStartedAt] = useState(initialCall?.startedAt ?? 0);
  const [ringingSec, setRingingSec] = useState(() =>
    initialCall ? Math.floor((Date.now() - initialCall.startedAt) / 1000) : 0
  );
  const [muted, setMuted] = useState(false);
  const [items, setItems] = useState<BannerItem[]>([]);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const idRef = useRef(0);

  useEffect(() => {
    setMuted(isRingtoneMuted());
    // 2026-12-13 連続スイープ 2141 #50: 着信音ミュート表示を同期する。
    // 他タブの切替は storage イベント、同一タブの別インスタンス
    // （app / fullscreen）の切替は下のカスタムイベントで再読込する。
    // 同期しないと表示と実状態がずれ、次回クリックが空振りしていた。
    const rereadMuted = () => setMuted(isRingtoneMuted());
    window.addEventListener("storage", rereadMuted);
    window.addEventListener("app:ringtone-muted-changed", rereadMuted);
    const updateFs = () => setIsFullscreen(!!document.fullscreenElement);
    updateFs();
    document.addEventListener("fullscreenchange", updateFs);
    return () => {
      window.removeEventListener("storage", rereadMuted);
      window.removeEventListener("app:ringtone-muted-changed", rereadMuted);
      document.removeEventListener("fullscreenchange", updateFs);
    };
  }, []);

  useEffect(() => {
    const onPush = (e: Event) => {
      const input = (e as CustomEvent<BannerItemInput>).detail;
      if (!input?.tag || !input?.text) return;
      setItems((prev) => coalescePush(prev, input, Date.now(), ++idRef.current));
    };
    // D4: 旧・左下トースト (DiscordToast) への app:toast を上部バナーへ
    // 取り込む。通知は上部バナーの1系統に統一した（DiscordToast は廃止）。
    // DND（取り込み中）の間はエラー系トーストを出さない。ただし sticky
    // （セッション期限切れなど、見逃すと困るもの）は DND 中でも出す。
    const onLegacyToast = (e: Event) => {
      const detail = (e as CustomEvent).detail || {};
      if (!detail.text) return;
      if (isDnd() && !detail.sticky) return;
      const kind: BannerItemInput["kind"] =
        detail.kind === "dm" ? "message" : detail.kind === "missed-call" ? "missed-call" : "notification";
      setItems((prev) =>
        coalescePush(
          prev,
          {
            tag: detail.tag || `toast-${++idRef.current}`,
            kind,
            title: detail.title || "Xcord",
            text: String(detail.text),
            avatarUrl: detail.avatarUrl as string | null | undefined,
            href: detail.href as string | undefined,
            sticky: !!detail.sticky,
          },
          Date.now(),
          ++idRef.current
        )
      );
    };
    const onDismiss = (e: Event) => {
      const tag = (e as CustomEvent<{ tag?: string }>).detail?.tag;
      if (!tag) return;
      setItems((prev) => prev.filter((t) => t.tag !== tag));
    };
    const onCallIncoming = (e: Event) => {
      const info = (e as CustomEvent<IncomingCallInfo>).detail;
      if (!info?.callId) return;
      // 同じ通話の再送（video フラグ更新）では呼び出し秒数をリセットしない。
      const isSameCall = callRef.current?.callId === info.callId;
      setCall(info);
      if (!isSameCall) {
        setCallStartedAt(Date.now());
        setRingingSec(0);
      }
    };
    const onCallCleared = (e: Event) => {
      const callId = (e as CustomEvent<{ callId?: string }>).detail?.callId;
      setCall((prev) => (callId && prev?.callId !== callId ? prev : null));
    };
    window.addEventListener(BANNER_EVENTS.push, onPush);
    window.addEventListener(BANNER_EVENTS.dismiss, onDismiss);
    window.addEventListener("app:toast", onLegacyToast);
    window.addEventListener(BANNER_EVENTS.callIncoming, onCallIncoming);
    window.addEventListener(BANNER_EVENTS.callCleared, onCallCleared);
    // DM ページが会話を開いた時に送る既存イベントも、バナーの消去として扱う
    window.addEventListener("app:toast-dismiss", onDismiss);
    return () => {
      window.removeEventListener(BANNER_EVENTS.push, onPush);
      window.removeEventListener(BANNER_EVENTS.dismiss, onDismiss);
      window.removeEventListener("app:toast", onLegacyToast);
      window.removeEventListener(BANNER_EVENTS.callIncoming, onCallIncoming);
      window.removeEventListener(BANNER_EVENTS.callCleared, onCallCleared);
      window.removeEventListener("app:toast-dismiss", onDismiss);
    };
  }, []);

  // 呼び出し秒数 + 自動消去（sticky は対象外）
  useEffect(() => {
    if (!call && items.length === 0) return;
    const t = window.setInterval(() => {
      if (call) setRingingSec(Math.floor((Date.now() - callStartedAt) / 1000));
      setItems((prev) => {
        const pruned = pruneExpired(prev, Date.now());
        return pruned.length === prev.length ? prev : pruned;
      });
    }, 500);
    return () => window.clearInterval(t);
  }, [call, callStartedAt, items.length]);

  // 2026-11-24 calls-persist N-1: ×・タップの消去はローカルの setItems
  // だけでは別インスタンス（app / fullscreen）に伝わらず、sticky バナー
  // がフルスクリーン出入りで復活した。dismissBanner(tag) 経由に一本化し、
  // 両インスタンスへ app:banner-dismiss を送る（自分のローカル除去も
  // イベントで届くが、即時性を保つためローカルでも消す）。
  const removeItem = useCallback((id: number) => {
    setItems((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const openItem = useCallback(
    (item: BannerItem) => {
      dismissBanner(item.tag);
      removeItem(item.id);
      if (item.href) router.push(item.href);
    },
    [removeItem, router]
  );

  const shouldRender =
    placement === "app"
      ? !isFullscreen
      : isFullscreen && !!hostRef.current && !!document.fullscreenElement?.contains(hostRef.current);

  const iconFor = (kind: BannerItem["kind"]) => {
    if (kind === "message") return <Mail size={16} className="text-indigo-400 shrink-0" />;
    if (kind === "missed-call") return <PhoneMissed size={16} className="text-red-400 shrink-0" />;
    return <Bell size={16} className="text-indigo-400 shrink-0" />;
  };

  return (
    <div ref={hostRef} className="contents" data-fullscreen-call-host={placement === "fullscreen" ? "" : undefined}>
      {shouldRender && (call || items.length > 0) && (
        <div
          className="fixed top-0 inset-x-0 z-[300] flex flex-col items-center gap-2 pt-[max(0.75rem,env(safe-area-inset-top))] pointer-events-none"
          role="region"
          aria-label="通知バナー"
          aria-live="polite"
        >
          {call && (
            <IncomingCallBanner
              call={call}
              ringingSec={ringingSec}
              muted={muted}
              onMuteToggle={() => {
                const next = !muted;
                setMuted(next);
                setRingtoneMuted(next);
                // 同一タブの別インスタンスへも表示同期する（#50）。
                window.dispatchEvent(new CustomEvent("app:ringtone-muted-changed"));
              }}
              onAccept={() => requestAcceptCall(call.callId)}
              onDecline={() => requestDeclineCall(call.callId)}
            />
          )}
          {items.map((item) => (
            <div
              key={item.id}
              className="banner-slide-down pointer-events-auto w-[min(480px,calc(100vw-1rem))] rounded-2xl bg-neutral-900/95 text-white shadow-2xl ring-1 ring-white/10 backdrop-blur px-3 py-2.5 flex items-start gap-3"
            >
              <div className="shrink-0 mt-0.5 relative">
                {item.avatarUrl ? (
                  <Avatar src={item.avatarUrl} size={36} />
                ) : (
                  <div className="w-9 h-9 rounded-full bg-indigo-500 flex items-center justify-center">
                    {iconFor(item.kind)}
                  </div>
                )}
                {item.count > 1 && (
                  <span className="absolute -top-1 -right-1 min-w-[18px] h-[18px] px-1 rounded-full bg-red-500 text-white text-[10px] font-bold flex items-center justify-center">
                    {item.count > 99 ? "99+" : item.count}
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={() => openItem(item)}
                className="flex-1 text-left min-w-0"
              >
                <div className="font-bold text-[14px] leading-tight truncate">
                  {item.title || "Xcord"}
                </div>
                <div className="text-[13px] leading-snug text-white/80 line-clamp-2 break-words">
                  {item.text}
                </div>
              </button>
              <button
                type="button"
                onClick={() => {
                  dismissBanner(item.tag);
                  removeItem(item.id);
                }}
                className="shrink-0 text-white/60 hover:text-white p-1 rounded"
                aria-label="この通知を消す"
                title="この通知を消す"
              >
                <X size={15} />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
