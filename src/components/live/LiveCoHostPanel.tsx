"use client";

// 共同配信者の追加・削除パネル（配信者のみ）。
// 共同配信者はマイクと字幕を送れる。配信の終了・設定・OBSキーは配信者のみ。

import { useEffect, useRef, useState } from "react";
import { Loader2, Search, UserPlus, Users, X } from "lucide-react";
import { LIVE_COHOST_MAX } from "@/lib/liveCoHosts";
import { CAPTION_SPEAKER_COLORS } from "@/lib/liveCaptionSpeakers";

export type LiveCoHost = { id: string; username: string; displayName: string | null; avatarUrl: string | null };

export default function LiveCoHostPanel({
  streamId, hostId, coHosts, onChange,
}: {
  streamId: string;
  hostId: string;
  coHosts: LiveCoHost[];
  onChange: (next: LiveCoHost[]) => void;
}) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<LiveCoHost[]>([]);
  const [searching, setSearching] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const seqRef = useRef(0);

  useEffect(() => {
    const q = query.trim();
    if (!q) { setResults([]); return; }
    const seq = ++seqRef.current;
    const timer = window.setTimeout(async () => {
      setSearching(true);
      try {
        const res = await fetch(`/api/users/search?q=${encodeURIComponent(q)}`);
        const data = await res.json().catch(() => []);
        if (seq !== seqRef.current) return;
        const list = Array.isArray(data) ? data : Array.isArray(data?.users) ? data.users : [];
        setResults(list.filter((u: LiveCoHost) => u.id !== hostId && !coHosts.some((c) => c.id === u.id)).slice(0, 6));
      } catch { if (seq === seqRef.current) setResults([]); }
      finally { if (seq === seqRef.current) setSearching(false); }
    }, 350);
    return () => window.clearTimeout(timer);
  }, [query, hostId, coHosts]);

  async function save(next: LiveCoHost[]) {
    setSaving(true); setError("");
    try {
      const res = await fetch(`/api/live/rooms/${encodeURIComponent(streamId)}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ coHostIds: next.map((c) => c.id) }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "共同配信者を更新できませんでした");
      onChange(Array.isArray(data.coHosts) ? data.coHosts : next);
      setQuery(""); setResults([]);
    } catch (e) { setError(e instanceof Error ? e.message : "共同配信者を更新できませんでした"); }
    finally { setSaving(false); }
  }

  const full = coHosts.length >= LIVE_COHOST_MAX;
  return (
    <section className="mt-5 rounded-2xl border-2 border-[color-mix(in_srgb,var(--text-primary)_18%,transparent)] bg-[var(--bg-primary)] p-4" aria-label="共同配信者">
      <h3 className="flex items-center gap-2 text-sm font-black text-[var(--text-primary)]"><Users size={16} className="text-rose-500"/>共同配信者（2人以上で配信）</h3>
      <p className="mt-1 text-xs font-medium text-[color-mix(in_srgb,var(--text-primary)_65%,transparent)]">
        追加した人はこの配信ページを開いてマイクと字幕を送れます。字幕は話者ごとに色分けされます（あなた＝水色）。最大{LIVE_COHOST_MAX}人。
      </p>
      <ul className="mt-3 flex flex-wrap gap-2">
        {coHosts.map((c, i) => {
          const color = CAPTION_SPEAKER_COLORS[(i + 1) % CAPTION_SPEAKER_COLORS.length];
          return (
            <li key={c.id} className="inline-flex items-center gap-2 rounded-full border-2 px-3 py-1 text-sm font-bold text-[var(--text-primary)]" style={{ borderColor: color.chip }}>
              <span className="h-2.5 w-2.5 rounded-full" style={{ background: color.chip }} aria-hidden />
              {c.displayName || c.username}
              <button type="button" disabled={saving} onClick={() => void save(coHosts.filter((x) => x.id !== c.id))} aria-label={`${c.displayName || c.username}を外す`} className="rounded-full p-0.5 hover:bg-rose-500/20 disabled:opacity-50"><X size={14}/></button>
            </li>
          );
        })}
        {coHosts.length === 0 && <li className="text-xs font-medium text-[color-mix(in_srgb,var(--text-primary)_55%,transparent)]">まだ追加していません</li>}
      </ul>
      {!full && (
        <div className="mt-3">
          <label className="relative block">
            <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[color-mix(in_srgb,var(--text-primary)_50%,transparent)]"/>
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="ユーザー名で検索して追加"
              className="w-full rounded-xl border-2 border-[color-mix(in_srgb,var(--text-primary)_30%,transparent)] bg-[var(--bg-secondary)] py-2 pl-9 pr-3 text-sm font-semibold text-[var(--text-primary)] outline-none focus:border-rose-500"/>
            {searching && <Loader2 size={15} className="absolute right-3 top-1/2 -translate-y-1/2 animate-spin"/>}
          </label>
          {results.length > 0 && (
            <ul className="mt-2 divide-y divide-[color-mix(in_srgb,var(--text-primary)_12%,transparent)] overflow-hidden rounded-xl border-2 border-[color-mix(in_srgb,var(--text-primary)_18%,transparent)]">
              {results.map((u) => (
                <li key={u.id}>
                  <button type="button" disabled={saving} onClick={() => void save([...coHosts, u])}
                    className="flex w-full items-center gap-3 bg-[var(--bg-secondary)] px-3 py-2 text-left text-sm font-bold text-[var(--text-primary)] hover:bg-rose-500/10 disabled:opacity-50">
                    <UserPlus size={15} className="text-rose-500"/>
                    <span className="min-w-0 flex-1 truncate">{u.displayName || u.username}<span className="ml-1.5 font-medium opacity-60">@{u.username}</span></span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {error && <p role="alert" className="mt-2 text-xs font-bold text-rose-500">{error}</p>}
    </section>
  );
}
