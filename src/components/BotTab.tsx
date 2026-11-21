"use client";
import { useState } from "react";
import useSWR from "swr";
import { Copy, Check, Trash2, Plus, Bot } from "lucide-react";

const fetcher = (url: string) => fetch(url).then((r) => r.json());

// Bot 管理タブ（B-53）。サーバーに Bot を作ると、専用のユーザー行
// （isBot=true）ができ、トークンを使って外部のプログラムから
// チャンネルへ投稿できる（Authorization: Bearer <token>）。
export default function BotTab({ server }: { server: any }) {
  const { data, mutate } = useSWR<any[]>(`/api/servers/${server.id}/bots`, fetcher);
  const list = Array.isArray(data) ? data : [];
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const [creating, setCreating] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  // 作成直後の平文トークン (この画面で1回だけ表示。再表示はできない)。
  const [createdToken, setCreatedToken] = useState<{ id: string; token: string } | null>(null);

  const create = async () => {
    if (!name.trim()) return;
    setError("");
    setCreating(true);
    const res = await fetch(`/api/servers/${server.id}/bots`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: name.trim() }),
    });
    const data = await res.json().catch(() => ({}));
    setCreating(false);
    if (!res.ok) { setError(data.error || "作成に失敗しました"); return; }
    if (data.token) setCreatedToken({ id: data.id, token: data.token });
    setName("");
    void mutate();
  };

  const remove = async (id: string) => {
    if (!confirm("この Bot を削除しますか？トークンは使えなくなり、サーバーから抜けます。過去の投稿は残ります。")) return;
    await fetch(`/api/servers/${server.id}/bots/${id}`, { method: "DELETE" });
    void mutate();
  };

  const copy = async (b: any) => {
    const token = createdToken && createdToken.id === b.id ? createdToken.token : "";
    if (!token) return;
    await navigator.clipboard.writeText(token).catch(() => {});
    setCopiedId(b.id);
    setTimeout(() => setCopiedId((v) => (v === b.id ? null : v)), 2000);
  };

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted">
        Bot はプログラムからチャンネルへ投稿するためのアカウントです。トークンを知っているプログラムだけが投稿できます。投稿先はこのサーバーのテキストチャンネルで、送信先のチャンネル ID とトークンを使います。
      </p>
      <div className="text-xs text-muted bg-tertiary/40 rounded-lg p-3 break-words">
        <div className="font-medium text-primary mb-1">使い方</div>
        <div>POST /api/bot/channels/＜チャンネルID＞/messages</div>
        <div>Authorization: Bearer ＜トークン＞</div>
        <div>&#123; &quot;content&quot;: &quot;こんにちは&quot; &#125;</div>
      </div>
      <div className="flex flex-col sm:flex-row gap-2">
        <input className="input flex-1" placeholder="Bot の名前（例：お知らせBot）" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} />
        <button className="btn flex items-center gap-1" onClick={create} disabled={creating || !name.trim()}>
          <Plus size={15} /> Bot を作成
        </button>
      </div>
      {error && <div className="text-sm text-red-400">{error}</div>}
      {createdToken && (
        <div className="text-xs bg-amber-500/10 border border-amber-500/40 rounded-lg p-3 break-all">
          <div className="font-medium text-amber-300 mb-1">トークンは今だけ表示されます。この画面を離れると再表示できません。</div>
          <code className="font-mono">{createdToken.token}</code>
        </div>
      )}
      {list.length === 0 ? (
        <div className="text-sm text-muted">まだ Bot がありません。</div>
      ) : (
        <div className="space-y-2">
          {list.map((b: any) => (
            <div key={b.id} className="border border-app rounded-lg p-3 space-y-2">
              <div className="flex items-center gap-2">
                <Bot size={16} className="text-sky-400 shrink-0" />
                <span className="font-medium">{b.name}</span>
                <span className="text-xs text-muted">作成者：{b.creator?.displayName || b.creator?.username || "不明"}</span>
                <button className="ml-auto text-muted hover:text-red-400" onClick={() => remove(b.id)} aria-label="削除">
                  <Trash2 size={15} />
                </button>
              </div>
              <div className="flex items-center gap-2">
                {createdToken && createdToken.id === b.id ? (
                  <>
                    <code className="text-xs bg-tertiary rounded px-2 py-1 truncate flex-1">{createdToken.token}</code>
                    <button className="btn-ghost border border-app text-xs flex items-center gap-1" onClick={() => copy(b)}>
                      {copiedId === b.id ? <Check size={13} /> : <Copy size={13} />}
                      {copiedId === b.id ? "コピー済み" : "トークンをコピー"}
                    </button>
                  </>
                ) : (
                  <span className="text-xs text-muted">トークンは作成時に1回だけ表示されます（再表示できません）。忘れた場合は作り直してください。</span>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
