"use client";

import { useState } from "react";
import { Check, Copy, MessageSquare, RefreshCw } from "lucide-react";

// OBSカスタムブラウザドック用チャットURLの発行パネル（配信者のみ表示）。
// URLは読み取り専用・最大12時間。再発行すると古いURLは無効になる。
export default function LiveObsDockPanel({ streamId }: { streamId: string }) {
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [expiresAt, setExpiresAt] = useState<string | null>(null);
  const [fallbackUrl, setFallbackUrl] = useState("");
  const [error, setError] = useState("");

  async function issueAndCopy(regenerate: boolean) {
    if (busy) return;
    if (regenerate && !window.confirm("新しいドックURLを発行します。古いURLは使えなくなります。いいですか？")) return;
    setBusy(true);
    setError("");
    setCopied(false);
    try {
      const res = await fetch(`/api/live/rooms/${streamId}/dock-link`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ regenerate }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.path) throw new Error(data.error || "ドックURLを発行できませんでした");
      const url = `${window.location.origin}${data.path}`;
      setExpiresAt(data.expiresAt || null);
      try {
        await navigator.clipboard.writeText(url);
        setFallbackUrl("");
        setCopied(true);
        window.setTimeout(() => setCopied(false), 2500);
      } catch {
        // クリップボードが使えない環境では、手でコピーできるよう表示する。
        setFallbackUrl(url);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "ドックURLを発行できませんでした");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-4 rounded-xl border-2 border-rose-500/45 bg-[var(--bg-primary)] p-4">
      <h3 className="flex items-center gap-2 text-sm font-black text-[var(--text-primary)]">
        <MessageSquare size={17} className="text-rose-500" />
        OBSドックでチャットを見る
      </h3>
      <p className="mt-1.5 text-sm font-semibold leading-relaxed text-[color-mix(in_srgb,var(--text-primary)_78%,transparent)]">
        OBSの「表示 → ドック → カスタムブラウザドック」に、このURLを貼るだけです。
        OBS側でログインし直す必要はありません。読み取り専用で、最大12時間使えます。
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        <button
          type="button"
          disabled={busy}
          onClick={() => void issueAndCopy(false)}
          className="inline-flex items-center gap-2 rounded-xl bg-rose-600 px-4 py-2.5 text-sm font-extrabold text-white shadow-lg shadow-rose-600/30 transition hover:bg-rose-500 disabled:opacity-50"
        >
          {copied ? <Check size={16} /> : <Copy size={16} />}
          {busy ? "発行中…" : copied ? "コピーした" : "OBSドック用リンクをコピー"}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => void issueAndCopy(true)}
          className="inline-flex items-center gap-2 rounded-xl border-2 border-[color-mix(in_srgb,var(--text-primary)_28%,transparent)] bg-[var(--bg-secondary)] px-4 py-2.5 text-sm font-extrabold text-[var(--text-primary)] transition hover:border-rose-500 disabled:opacity-50"
        >
          <RefreshCw size={15} />
          再発行（古いリンクを無効化）
        </button>
      </div>
      {expiresAt && (
        <p className="mt-2 text-xs font-bold text-[color-mix(in_srgb,var(--text-primary)_62%,transparent)]">
          有効期限：{new Date(expiresAt).toLocaleString([], { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}まで
        </p>
      )}
      {fallbackUrl && (
        <input
          readOnly
          value={fallbackUrl}
          onFocus={(e) => e.currentTarget.select()}
          aria-label="OBSドック用リンク"
          className="mt-3 w-full rounded-lg border-2 border-[color-mix(in_srgb,var(--text-primary)_30%,transparent)] bg-[var(--bg-secondary)] px-3 py-2 font-mono text-xs font-semibold text-[var(--text-primary)]"
        />
      )}
      {error && <p role="alert" className="mt-2 text-sm font-bold text-rose-500">{error}</p>}
    </div>
  );
}
