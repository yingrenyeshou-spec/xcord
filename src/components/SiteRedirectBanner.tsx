"use client";
import { useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { ArrowRight, X } from "lucide-react";
import { shouldShowSiteRedirect, type SiteRedirectSetting } from "@/lib/siteRedirect";

// サイト移転案内バナー（管理画面で設定）。
// - link: 上部バナー＋移動ボタン
// - redirect: カウントダウン後に自動移動。「キャンセル」でそのセッション中は再表示しない
// - /admin 配下と、移動先ホストが現在のホストと同じ場合は出さない（往復ループ防止）
export default function SiteRedirectBanner() {
  const pathname = usePathname() || "/";
  const [setting, setSetting] = useState<SiteRedirectSetting | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const [remaining, setRemaining] = useState<number | null>(null);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    let alive = true;
    fetch("/api/site-redirect")
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (alive && data) setSetting(data);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  const visible =
    !!setting && !dismissed && shouldShowSiteRedirect(setting, window.location.host, pathname);

  // キャンセル済みチェック（設定が変わったら再表示されるよう updatedAt をキーに含める）
  useEffect(() => {
    if (!setting) return;
    try {
      const key = `site-redirect-dismissed:${setting.updatedAt || ""}:${setting.targetUrl}`;
      if (sessionStorage.getItem(key)) setDismissed(true);
    } catch {}
  }, [setting]);

  // ログイン引き継ぎ付きで移動する。発行に失敗したら通常の移動先へ。
  const move = async () => {
    if (!setting) return;
    try {
      const r = await fetch("/api/site-transfer/start", { method: "POST" });
      const data = r.ok ? await r.json() : null;
      window.location.href = data?.url || setting.targetUrl;
    } catch {
      window.location.href = setting.targetUrl;
    }
  };
  const moveRef = useRef(move);
  moveRef.current = move;

  useEffect(() => {
    if (!visible || !setting || setting.mode !== "redirect") return;
    const delay = Math.min(30, Math.max(0, setting.delaySeconds ?? 3));
    if (delay === 0) {
      void moveRef.current();
      return;
    }
    setRemaining(delay);
    const started = Date.now();
    timerRef.current = setInterval(() => {
      const left = delay - (Date.now() - started) / 1000;
      if (left <= 0) {
        if (timerRef.current) clearInterval(timerRef.current);
        void moveRef.current();
      } else {
        setRemaining(Math.ceil(left));
      }
    }, 200);
    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
    };
  }, [visible, setting]);

  if (!visible || !setting) return null;

  const cancel = () => {
    if (timerRef.current) clearInterval(timerRef.current);
    try {
      sessionStorage.setItem(
        `site-redirect-dismissed:${setting.updatedAt || ""}:${setting.targetUrl}`,
        "1"
      );
    } catch {}
    setDismissed(true);
  };

  const message =
    setting.message ||
    (setting.mode === "redirect" ? "新しいサイトへ移動します" : "新しいサイトはこちらです");

  return (
    <div
      role="alert"
      className="fixed top-0 left-0 right-0 z-[200] flex items-center justify-center gap-3 flex-wrap px-4 py-2.5 text-sm font-medium text-white"
      style={{ background: "var(--accent-btn)" }}
    >
      <span>
        {message}
        {setting.mode === "redirect" && remaining !== null ? `（${remaining}秒後に移動）` : ""}
      </span>
      <a
        href={setting.targetUrl}
        onClick={(e) => {
          e.preventDefault();
          void move();
        }}
        className="inline-flex items-center gap-1 rounded-md bg-white px-3 py-1 font-semibold"
        style={{ color: "var(--accent-btn)" }}
      >
        今すぐ移動 <ArrowRight size={16} />
      </a>
      <button
        type="button"
        onClick={cancel}
        className="inline-flex items-center gap-1 rounded-md border border-white/60 px-3 py-1"
        aria-label="閉じる"
      >
        <X size={16} /> キャンセル
      </button>
    </div>
  );
}
