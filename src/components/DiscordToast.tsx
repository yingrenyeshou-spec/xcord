"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Mail, Bell, Hash, X, PhoneMissed, Trash2 } from "lucide-react";
import Avatar from "./Avatar";

// DM・メンション・グループ・不在着信などの通知を、画面の左下(ユーザーパネルの少し上)に積み上げて表示する。
// - 同じ会話からの連続通知は1枚にまとめて件数表示(同じタグは置き換え)
// - マウスを乗せている間は自動で消えない
// - 各通知の「×」と、2件以上ある時の「すべて消す」で手動で消せる
// - 不在着信は自分で閉じるまで残る(sticky)
// - クリックで該当のDM・チャンネル・投稿へ遷移
type ToastItem = {
  id: number;
  tag: string;
  text: string;
  kind: string;
  avatarUrl?: string | null;
  href?: string;
  count: number;
  sticky: boolean;
  expiresAt: number;
  leaving?: boolean;
};

const AUTO_DISMISS_MS = 7000;
const HOVER_EXTEND_MS = 3000;
const MAX_VISIBLE = 4;
const MAX_STORED = 30;

export default function DiscordToast() {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [hovering, setHovering] = useState(false);
  const router = useRouter();
  const counter = useRef(0);

  const remove = useCallback((id: number) => {
    setToasts((prev) => prev.map((t) => (t.id === id ? { ...t, leaving: true } : t)));
    window.setTimeout(() => setToasts((prev) => prev.filter((t) => t.id !== id)), 220);
  }, []);

  const clearAll = useCallback(() => {
    setToasts((prev) => prev.map((t) => ({ ...t, leaving: true })));
    window.setTimeout(() => setToasts([]), 220);
  }, []);

  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent).detail || {};
      if (!detail.text) return;
      const tag: string = detail.tag || `t-${++counter.current}`;
      const sticky = !!detail.sticky;
      setToasts((prev) => {
        const existing = prev.find((t) => t.tag === tag && !t.leaving);
        const base = {
          text: detail.text as string,
          kind: (detail.kind as string) || "discord",
          avatarUrl: detail.avatarUrl as string | null | undefined,
          href: detail.href as string | undefined,
          sticky,
          expiresAt: Date.now() + AUTO_DISMISS_MS,
        };
        if (existing) {
          // 同じ会話の連続通知は1枚にまとめ、件数を増やす(最新の本文に差し替え)
          return prev.map((t) => (t.id === existing.id ? { ...t, ...base, count: t.count + 1 } : t));
        }
        const next = [...prev, { id: ++counter.current, tag, count: 1, ...base }];
        return next.slice(-MAX_STORED);
      });
    };
    const onDismissTag = (e: Event) => {
      // 該当の会話を開いた時などに、その会話の通知を片付ける
      const tag = (e as CustomEvent).detail?.tag;
      if (!tag) return;
      setToasts((prev) => prev.filter((t) => t.tag !== tag));
    };
    window.addEventListener("app:toast", handler);
    window.addEventListener("app:toast-dismiss", onDismissTag);
    return () => {
      window.removeEventListener("app:toast", handler);
      window.removeEventListener("app:toast-dismiss", onDismissTag);
    };
  }, []);

  // 自動で消す(ホバー中・sticky は対象外)
  useEffect(() => {
    if (toasts.length === 0) return;
    const timer = window.setInterval(() => {
      if (hovering) return;
      const now = Date.now();
      const expired = toasts.filter((t) => !t.sticky && !t.leaving && t.expiresAt <= now);
      expired.forEach((t) => remove(t.id));
    }, 500);
    return () => window.clearInterval(timer);
  }, [toasts, hovering, remove]);

  const openToast = (t: ToastItem) => {
    if (t.href) router.push(t.href);
    remove(t.id);
  };

  if (toasts.length === 0) return null;

  const iconFor = (kind: string) => {
    if (kind === "dm") return <Mail size={16} className="accent shrink-0" />;
    if (kind === "post") return <Bell size={16} className="accent shrink-0" />;
    if (kind === "missed-call") return <PhoneMissed size={16} className="text-red-400 shrink-0" />;
    return <Hash size={16} className="accent shrink-0" />;
  };

  // 新しいものを下(ユーザーパネル側)に出す。多い時は古いものから畳んで件数だけ表示。
  const live = toasts.filter((t) => !t.leaving);
  const visible = toasts.slice(-MAX_VISIBLE);
  const hiddenCount = Math.max(0, live.length - visible.filter((t) => !t.leaving).length);

  return (
    <div
      className="fixed left-3 md:left-[84px] z-[100] flex flex-col gap-2 w-[340px] max-w-[calc(100vw-1.5rem)]"
      style={{ bottom: "calc(env(safe-area-inset-bottom, 0px) + 84px)" }}
      onMouseEnter={() => setHovering(true)}
      onMouseLeave={() => {
        setHovering(false);
        // 離れた後すぐ消えないよう、少し猶予を足す
        setToasts((prev) => prev.map((t) => ({ ...t, expiresAt: Math.max(t.expiresAt, Date.now() + HOVER_EXTEND_MS) })));
      }}
      role="region"
      aria-label="通知"
      aria-live="polite"
    >
      {(live.length >= 2 || hiddenCount > 0) && (
        <div className="flex items-center justify-between text-xs text-muted px-1">
          <span>{hiddenCount > 0 ? `ほか ${hiddenCount} 件の通知` : `通知 ${live.length} 件`}</span>
          <button
            type="button"
            onClick={clearAll}
            className="flex items-center gap-1 px-2 py-1 rounded bg-secondary hover:text-primary transition-colors"
          >
            <Trash2 size={12} /> すべて消す
          </button>
        </div>
      )}
      {visible.map((t) => (
        <div
          key={t.id}
          className={`discord-toast flex items-start gap-3 ${t.leaving ? "toast-leave" : "toast-enter"}`}
        >
          <div className="shrink-0 mt-0.5 relative">
            {t.avatarUrl
              ? <Avatar src={t.avatarUrl} size={32} />
              : <div className="w-8 h-8 rounded-full accent-bg flex items-center justify-center">{iconFor(t.kind)}</div>
            }
            {t.count > 1 && (
              <span className="absolute -top-1 -right-1 min-w-[18px] h-[18px] px-1 rounded-full bg-red-500 text-white text-[10px] font-bold flex items-center justify-center">
                {t.count > 99 ? "99+" : t.count}
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={() => openToast(t)}
            className="flex-1 text-sm leading-[1.4] text-left min-w-0 text-primary hover:underline break-words line-clamp-3"
          >
            {t.text}
          </button>
          <button
            type="button"
            onClick={(e) => { e.stopPropagation(); remove(t.id); }}
            className="shrink-0 text-muted hover:text-primary p-0.5 rounded transition-colors"
            aria-label="この通知を消す"
            title="この通知を消す"
          >
            <X size={14} />
          </button>
        </div>
      ))}
    </div>
  );
}
