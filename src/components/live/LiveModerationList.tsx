"use client";

import { useState } from "react";

type Item = { userId: string; until: string | null; user: { username: string; displayName: string | null } | null };

/** 配信者向け: 停止中・BAN中の一覧と解除。開いたときに読み込む。 */
export default function LiveModerationList({ streamId }: { streamId: string }) {
  const [items, setItems] = useState<Item[] | null>(null);
  const [error, setError] = useState("");
  const url = `/api/live/rooms/${streamId}/moderate`;
  async function load() {
    try {
      const res = await fetch(url, { cache: "no-store" });
      if (!res.ok) throw new Error();
      setItems((await res.json()).items); setError("");
    } catch { setError("読み込めませんでした"); }
  }
  async function unban(userId: string) {
    const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ userId, action: "unban" }) }).catch(() => null);
    if (res?.ok) await load(); else setError("解除できませんでした");
  }
  return (
    <details className="mt-4 rounded-2xl border border-app bg-secondary p-4 text-sm" onToggle={(e) => { if (e.currentTarget.open) void load(); }}>
      <summary className="cursor-pointer font-black text-primary">停止・BANしたユーザー</summary>
      {error && <p role="alert" className="mt-2 text-rose-500">{error}</p>}
      {items?.length === 0 && <p className="mt-2 text-muted">いません。</p>}
      {items?.map((i) => (
        <div key={i.userId} className="mt-2 flex items-center justify-between gap-2">
          <span className="text-primary">{i.user?.displayName || i.user?.username || "不明"} <span className="text-muted">{i.until ? `${new Date(i.until).toLocaleTimeString()} まで停止` : "BAN"}</span></span>
          <button type="button" className="btn-ghost border border-app" onClick={() => void unban(i.userId)}>解除</button>
        </div>
      ))}
    </details>
  );
}
