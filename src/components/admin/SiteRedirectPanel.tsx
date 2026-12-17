"use client";
import { useEffect, useState } from "react";
import { ArrowRightLeft } from "lucide-react";
import type { SiteRedirectMode } from "@/lib/siteRedirect";

// 管理画面: サイト移転案内（リンク表示／リダイレクト）の設定。
// 移動先ホストが現在のホストと同じサイトでは案内は出ないため、
// 両サイトが同じDBを共有していても往復ループにならない。
export default function SiteRedirectPanel() {
  const [mode, setMode] = useState<SiteRedirectMode>("off");
  const [targetUrl, setTargetUrl] = useState("");
  const [message, setMessage] = useState("");
  const [delaySeconds, setDelaySeconds] = useState(3);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState("");

  useEffect(() => {
    fetch("/api/site-redirect")
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!data) return;
        setMode(data.mode === "link" || data.mode === "redirect" ? data.mode : "off");
        setTargetUrl(data.targetUrl || "");
        setMessage(data.message || "");
        setDelaySeconds(typeof data.delaySeconds === "number" ? data.delaySeconds : 3);
      })
      .catch(() => {})
      .finally(() => setLoading(false));
  }, []);

  const save = async () => {
    setSaving(true);
    setMsg("");
    try {
      const res = await fetch("/api/site-redirect", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode, targetUrl, message, delaySeconds }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "保存に失敗しました");
      setTargetUrl(data.targetUrl || "");
      setMsg(mode === "off" ? "案内をオフにしました" : "保存しました。サイト上部に案内が出ます");
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "保存に失敗しました");
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="card space-y-3">
      <div className="flex items-center gap-2 font-bold">
        <ArrowRightLeft size={18} className="text-sky-400" /> サイト移転の案内
      </div>
      <div className="flex gap-2 flex-wrap">
        {(
          [
            ["off", "オフ"],
            ["link", "リンク表示"],
            ["redirect", "リダイレクト"],
          ] as [SiteRedirectMode, string][]
        ).map(([value, label]) => (
          <button
            key={value}
            type="button"
            className={mode === value ? "btn text-sm" : "btn-ghost border border-app text-sm"}
            onClick={() => setMode(value)}
          >
            {label}
          </button>
        ))}
      </div>
      <input
        className="input w-full"
        placeholder="移動先URL（https://...）"
        value={targetUrl}
        onChange={(e) => setTargetUrl(e.target.value)}
        inputMode="url"
      />
      <input
        className="input w-full"
        maxLength={200}
        placeholder="表示文（空なら既定文）"
        value={message}
        onChange={(e) => setMessage(e.target.value)}
      />
      {mode === "redirect" && (
        <label className="flex items-center gap-2 text-sm">
          移動までの秒数
          <input
            className="input w-20"
            type="number"
            min={0}
            max={30}
            value={delaySeconds}
            onChange={(e) => setDelaySeconds(Math.min(30, Math.max(0, Number(e.target.value) || 0)))}
          />
          秒
        </label>
      )}
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div className="text-xs text-muted">
          移動先と同じホストのサイトでは案内は出ません。管理画面ではリダイレクトしません。
        </div>
        <button className="btn text-sm" onClick={save} disabled={saving || loading}>
          {saving ? "保存中..." : "保存"}
        </button>
      </div>
      {msg && <div className="text-sm">{msg}</div>}
    </section>
  );
}
