"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import useSWR from "swr";
import { MessagesSquare, Plus, X, Archive } from "lucide-react";
import { formatClockTime } from "@/lib/utils";

const fetcher = (url: string) => fetch(url).then((r) => r.json());

// フォーラムチャンネル（B-51）。投稿はスレッドそのもので、
// タイトル＋本文を書いて新規投稿するとスレッドが作られる。
export default function ForumPanel({ serverId, channelId, channelName, channel }: {
  serverId: string;
  channelId: string;
  channelName: string;
  channel?: any;
}) {
  const router = useRouter();
  const { data, mutate } = useSWR<any[]>(`/api/servers/${serverId}/channels/${channelId}/threads`, fetcher);
  const posts = Array.isArray(data) ? data : [];
  const [showForm, setShowForm] = useState(false);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState("");

  const submit = async () => {
    if (!title.trim() || !body.trim()) return;
    setError("");
    setCreating(true);
    const res = await fetch(`/api/servers/${serverId}/channels/${channelId}/threads`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: title.trim(), body: body.trim() }),
    });
    const data = await res.json().catch(() => ({}));
    setCreating(false);
    if (!res.ok) { setError(data.error || "投稿できませんでした"); return; }
    setTitle("");
    setBody("");
    setShowForm(false);
    void mutate();
    router.push(`/servers/${serverId}/channels/${data.id}`);
  };

  return (
    <section className="flex-1 flex flex-col min-w-0 min-h-0">
      <header className="channel-header-safe flex items-center gap-2 px-3 border-b border-app min-h-[48px]">
        <MessagesSquare size={18} className="text-muted shrink-0" />
        <span className="font-bold truncate">{channelName}</span>
        {channel?.topic && <span className="text-sm text-muted truncate hidden md:inline">{channel.topic}</span>}
        <button className="btn ml-auto flex items-center gap-1 text-sm" onClick={() => setShowForm(true)}>
          <Plus size={15} /> 新規投稿
        </button>
      </header>

      {showForm && (
        <div className="border-b border-app p-4 space-y-3 min-h-0 overflow-y-auto overscroll-contain">
          <div className="flex items-center justify-between">
            <h2 className="font-bold">新規投稿</h2>
            <button className="text-muted hover:text-primary p-1" onClick={() => setShowForm(false)} aria-label="閉じる"><X size={18} /></button>
          </div>
          <input
            className="input w-full"
            placeholder="タイトル"
            maxLength={100}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            autoFocus
          />
          <textarea
            className="input min-h-[120px] w-full"
            placeholder="本文を書く…"
            maxLength={2000}
            value={body}
            onChange={(e) => setBody(e.target.value)}
          />
          {error && <div className="text-sm text-red-400">{error}</div>}
          <div className="flex justify-end">
            <button className="btn" onClick={submit} disabled={creating || !title.trim() || !body.trim()}>
              {creating ? "投稿中…" : "投稿する"}
            </button>
          </div>
        </div>
      )}

      <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain p-3 space-y-2">
        {posts.length === 0 ? (
          <div className="text-center text-sm text-muted py-10">
            まだ投稿がありません。「新規投稿」から最初の投稿を書いてみよう。
          </div>
        ) : (
          posts.map((t: any) => (
            <div
              key={t.id}
              className={`border border-app rounded-lg p-3 cursor-pointer hover:bg-tertiary ${t.archivedAt ? "opacity-60" : ""}`}
              onClick={() => router.push(`/servers/${serverId}/channels/${t.id}`)}
            >
              <div className="flex items-center gap-2">
                <span className="font-medium truncate">{t.name}</span>
                {t.archivedAt && (
                  <span className="text-[11px] font-bold bg-tertiary text-muted rounded px-1.5 py-px shrink-0 flex items-center gap-1">
                    <Archive size={10} /> アーカイブ済み
                  </span>
                )}
              </div>
              <div className="text-sm text-muted mt-1 line-clamp-2 break-words">
                {t.rootMessage?.content || ""}
              </div>
              <div className="text-xs text-muted mt-1">
                {t.rootMessage?.user?.displayName || "ユーザー"} · {t.messageCount}件のメッセージ
                {t.lastMessageAt ? ` · 最終活動 ${formatClockTime(t.lastMessageAt)}` : ""}
              </div>
            </div>
          ))
        )}
      </div>
    </section>
  );
}
