"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Mail, Bell, Hash, X } from "lucide-react";
import Avatar from "./Avatar";

// サーバーのメッセージ(メンション)・DM・通知ONにしているユーザーの投稿を、
// 画面右上のバナー(トースト)として一時表示するコンポーネント。
// クリックすると該当のDM・投稿・チャンネルへ直接遷移できる。
type ToastItem = {
  id: number;
  text: string;
  kind: string;
  avatarUrl?: string | null;
  href?: string;
  leaving?: boolean;
};

export default function DiscordToast() {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const router = useRouter();

  useEffect(() => {
    let counter = 0;
    const handler = (e: Event) => {
      const detail = (e as CustomEvent).detail;
      const id = ++counter;
      setToasts((prev) => [
        ...prev,
        { id, text: detail.text, kind: detail.kind, avatarUrl: detail.avatarUrl, href: detail.href },
      ]);
      setTimeout(() => dismiss(id), 5800);
    };
    window.addEventListener("app:toast", handler);
    return () => window.removeEventListener("app:toast", handler);
  }, []);

  const dismiss = (id: number) => {
    setToasts((prev) => prev.map((t) => (t.id === id ? { ...t, leaving: true } : t)));
    setTimeout(() => setToasts((prev) => prev.filter((t) => t.id !== id)), 220);
  };

  const openToast = (t: ToastItem) => {
    if (t.href) router.push(t.href);
    dismiss(t.id);
  };

  if (toasts.length === 0) return null;

  const iconFor = (kind: string) => {
    if (kind === "dm") return <Mail size={16} className="accent shrink-0" />;
    if (kind === "post") return <Bell size={16} className="accent shrink-0" />;
    return <Hash size={16} className="accent shrink-0" />;
  };

  return (
    <div className="fixed top-4 right-4 z-[100] flex flex-col gap-2 w-[360px] max-w-[calc(100vw-2rem)]">
      {toasts.map((t) => (
        <div
          key={t.id}
          className={`discord-toast flex items-start gap-3 ${t.leaving ? "toast-leave" : "toast-enter"}`}
        >
          {/* アバター or アイコン */}
          <div className="shrink-0 mt-0.5">
            {t.avatarUrl
              ? <Avatar src={t.avatarUrl} size={32} />
              : <div className="w-8 h-8 rounded-full accent-bg flex items-center justify-center">{iconFor(t.kind)}</div>
            }
          </div>
          {/* テキスト */}
          <button
            type="button"
            onClick={() => openToast(t)}
            className="flex-1 text-sm leading-[1.4] text-left min-w-0 text-primary hover:underline"
          >
            {t.text}
          </button>
          {/* 閉じるボタン */}
          <button
            type="button"
            onClick={(e) => { e.stopPropagation(); dismiss(t.id); }}
            className="shrink-0 text-muted hover:text-primary p-0.5 rounded transition-colors"
            aria-label="閉じる"
          >
            <X size={14} />
          </button>
        </div>
      ))}
    </div>
  );
}
