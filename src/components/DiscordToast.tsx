"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Mail, Bell, Hash } from "lucide-react";
import Avatar from "./Avatar";

// サーバーのメッセージ(メンション)・DM・通知ONにしているユーザーの投稿を、
// 画面右上のバナー(トースト)として一時表示するコンポーネント。
// RealtimeConnector が dispatch する "app:toast" イベントを受け取る。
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
      // 消える前にフェードアウトのモーションを挟んでから、実際にDOMから外す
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
    if (kind === "dm") return <Mail size={18} className="accent shrink-0 mt-0.5" />;
    if (kind === "post") return <Bell size={18} className="accent shrink-0 mt-0.5" />;
    return <Hash size={18} className="accent shrink-0 mt-0.5" />;
  };

  return (
    <div className="fixed top-4 right-4 z-[100] flex flex-col gap-2 max-w-sm">
      {toasts.map((t) => (
        <button
          key={t.id}
          type="button"
          onClick={() => openToast(t)}
          className={`card shadow-lg border border-app flex items-start gap-2 text-left w-full hover-lift ${t.leaving ? "toast-leave" : "toast-enter"}`}
        >
          {t.avatarUrl ? <Avatar src={t.avatarUrl} size={28} className="shrink-0 mt-0.5" /> : iconFor(t.kind)}
          <div className="text-sm leading-snug">{t.text}</div>
        </button>
      ))}
    </div>
  );
}
