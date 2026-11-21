"use client";
import { useState } from "react";
import useSWR from "swr";
import { Copy, Check, Trash2, Plus, Webhook as WebhookIcon } from "lucide-react";

const fetcher = (url: string) => fetch(url).then((r) => r.json());

// Webhook 管理タブ（B-12）。URL をコピーして外部サービス（GitHub
// Actions など）に貼るだけで、そのチャンネルへ投稿できる。
export default function WebhookTab({ server }: { server: any }) {
  const { data, mutate } = useSWR<any[]>(`/api/servers/${server.id}/webhooks`, fetcher);
  const list = Array.isArray(data) ? data : [];
  const textChannels = (server.channels || []).filter((c: any) => c.type === "text");
  const [name, setName] = useState("");
  const [channelId, setChannelId] = useState(textChannels[0]?.id || "");
  const [error, setError] = useState("");
  const [creating, setCreating] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  // 作成直後の Webhook URL (この画面で1回だけ表示。再表示はできない)。
  const [createdUrl, setCreatedUrl] = useState<string | null>(null);

  const webhookUrl = (w: any) =>
    typeof window !== "undefined" && w.token ? `${window.location.origin}/api/webhooks/${w.id}/${w.token}` : "";

  const create = async () => {
    if (!name.trim() || !channelId) return;
    setError("");
    setCreating(true);
    const res = await fetch(`/api/servers/${server.id}/webhooks`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: name.trim(), channelId }),
    });
    const data = await res.json().catch(() => ({}));
    setCreating(false);
    if (!res.ok) { setError(data.error || "作成に失敗しました"); return; }
    if (data.token && typeof window !== "undefined") {
      setCreatedUrl(`${window.location.origin}/api/webhooks/${data.id}/${data.token}`);
    }
    setName("");
    void mutate();
  };

  const remove = async (id: string) => {
    if (!confirm("この Webhook を削除しますか？URL は使えなくなります。過去の投稿は残ります。")) return;
    await fetch(`/api/servers/${server.id}/webhooks/${id}`, { method: "DELETE" });
    void mutate();
  };

  const copy = async (w: any) => {
    const url = webhookUrl(w);
    if (!url) return;
    await navigator.clipboard.writeText(url).catch(() => {});
    setCopiedId(w.id);
    setTimeout(() => setCopiedId((v) => (v === w.id ? null : v)), 2000);
  };

  const copyCreatedUrl = async () => {
    if (!createdUrl) return;
    await navigator.clipboard.writeText(createdUrl).catch(() => {});
    setCopiedId("created");
    setTimeout(() => setCopiedId((v) => (v === "created" ? null : v)), 2000);
  };

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted">
        Webhook は外部サービスからチャンネルへ投稿するための URL です。URL を知っている人は誰でも投稿できるので、GitHub Actions や CI の通知先など、信頼できるサービスにだけ貼ってください。
      </p>
      <div className="flex flex-col sm:flex-row gap-2">
        <input className="input flex-1" placeholder="Webhook の名前（例：GitHub通知）" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} />
        <select className="input sm:w-48" value={channelId} onChange={(e) => setChannelId(e.target.value)} aria-label="投稿先チャンネル">
          {textChannels.map((c: any) => (
            <option key={c.id} value={c.id}>#{c.name}</option>
          ))}
        </select>
        <button className="btn flex items-center gap-1 justify-center" onClick={create} disabled={creating || !name.trim() || !channelId}>
          <Plus size={16} /> 作成
        </button>
      </div>
      {error && <div className="text-sm text-red-400">{error}</div>}
      {createdUrl && (
        <div className="text-xs bg-amber-500/10 border border-amber-500/40 rounded-lg p-3 break-all">
          <div className="font-medium text-amber-300 mb-1">Webhook URL は今だけ表示されます。この画面を離れると再表示できません。</div>
          <div className="font-mono">{createdUrl}</div>
          <button className="btn-ghost border border-app text-xs px-2 py-1 mt-2 flex items-center gap-1" onClick={() => void copyCreatedUrl()}>
            {copiedId === "created" ? <Check size={13} /> : <Copy size={13} />} {copiedId === "created" ? "コピー済み" : "URLをコピー"}
          </button>
        </div>
      )}
      {list.length === 0 ? (
        <div className="text-sm text-muted">まだ Webhook はありません。上のフォームから作れます。</div>
      ) : (
        <div className="space-y-2">
          {list.map((w: any) => (
            <div key={w.id} className="card p-3 flex items-start gap-3">
              <WebhookIcon size={20} className="text-muted shrink-0 mt-0.5" />
              <div className="flex-1 min-w-0">
                <div className="font-medium truncate">{w.name}</div>
                <div className="text-xs text-muted">#{w.channel?.name || "?"} · 作成者 {w.creator?.displayName || w.creator?.username || "?"}</div>
                {w.token ? (
                  <div className="text-xs text-muted truncate mt-1 font-mono">{webhookUrl(w)}</div>
                ) : (
                  <div className="text-xs text-muted mt-1">URLは作成時に1回だけ表示されます（再表示できません）。忘れた場合は作り直してください。</div>
                )}
              </div>
              {w.token ? (
                <button className="btn-ghost border border-app text-xs px-2 py-1.5 shrink-0 flex items-center gap-1" onClick={() => void copy(w)}>
                  {copiedId === w.id ? <Check size={13} /> : <Copy size={13} />} {copiedId === w.id ? "コピー済み" : "URLをコピー"}
                </button>
              ) : null}
              <button className="btn-ghost border border-app text-xs px-2 py-1.5 shrink-0 text-red-400" onClick={() => void remove(w.id)} aria-label="Webhook を削除">
                <Trash2 size={13} />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
