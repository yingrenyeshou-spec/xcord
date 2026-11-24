"use client";
// メッセージ転送モーダル（同じサーバー内のチャンネルへ転送する）。
import { useRef, useState } from "react";
import useSWR from "swr";
import { Hash, Volume2, X, Forward } from "lucide-react";
import Avatar from "@/components/Avatar";
import { useModalDialog } from "@/hooks/useModalDialog";

const fetcher = (url: string) => fetch(url).then((r) => r.json());

type Props = {
  serverId: string;
  message: any;
  onClose: () => void;
};

export default function ForwardMessageModal({ serverId, message, onClose }: Props) {
  const { data: server } = useSWR(`/api/servers/${serverId}`, fetcher);
  const channels: any[] = (server?.channels || []).filter((c: any) => c.type === "text" || c.type === "voice");
  // スレッドはサーバー詳細 API が別キー threads で返す。転送 API は同一
  // サーバー内の任意チャンネル（スレッド含む）を認めるため選択肢に入れる。
  // アーカイブ済みスレッドは転送先にできないので除く。
  const threads: any[] = (server?.threads || []).filter((t: any) => !t.archivedAt);
  const [targetId, setTargetId] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const panelRef = useRef<HTMLDivElement>(null);
  // D4: Esc閉じ・フォーカストラップ・フォーカス復帰を共通フックへ統一。
  useModalDialog({ onClose, panelRef });

  const forward = async () => {
    if (!targetId || saving) return;
    setSaving(true);
    setError("");
    const res = await fetch(`/api/channels/${message.channelId}/messages/${message.id}/forward`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ channelId: targetId }),
    });
    const data = await res.json().catch(() => ({}));
    setSaving(false);
    if (!res.ok) {
      setError(data.error || "転送に失敗しました");
      return;
    }
    window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "転送しました", kind: "discord" } }));
    onClose();
  };

  return (
    <div className="modal-overlay fixed inset-0 z-50 flex items-center justify-center px-3" role="dialog" aria-modal="true">
      <div className="absolute inset-0 bg-black/60" onClick={onClose} />
      <div ref={panelRef} tabIndex={-1} className="modal-panel relative w-full max-w-md bg-secondary border border-app rounded-xl shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between p-3 border-b border-app">
          <div className="font-bold flex items-center gap-2"><Forward size={16} /> メッセージを転送</div>
          <button onClick={onClose} className="text-muted hover:text-primary" aria-label="閉じる"><X size={18} /></button>
        </div>
        <div className="p-3 space-y-3">
          <div className="flex items-start gap-2 border border-app rounded-lg p-2 bg-tertiary/40">
            <Avatar src={message.user?.avatarUrl} name={message.user?.displayName || message.user?.username} size={32} className="shrink-0" />
            <div className="min-w-0">
              <div className="text-sm font-semibold truncate">{message.user?.displayName || message.user?.username}</div>
              <div className="text-sm text-muted break-words line-clamp-2">{message.content || (message.images?.length ? `添付ファイル ${message.images.length}件` : "（内容なし）")}</div>
            </div>
          </div>
          <div>
            <label className="text-sm text-muted">転送先のチャンネル</label>
            <select className="input mt-1" value={targetId} onChange={(e) => setTargetId(e.target.value)}>
              <option value="">チャンネルを選択</option>
              {channels.map((c: any) => (
                <option key={c.id} value={c.id}>{c.type === "voice" ? "🔊 " : "# "}{c.name}</option>
              ))}
              {threads.length > 0 && (
                <optgroup label="スレッド">
                  {threads.map((t: any) => (
                    <option key={t.id} value={t.id}>🧵 {t.name}</option>
                  ))}
                </optgroup>
              )}
            </select>
          </div>
          {error && <div className="text-sm text-red-400">{error}</div>}
          <button className="btn w-full" onClick={forward} disabled={!targetId || saving}>
            {saving ? "転送中…" : "転送する"}
          </button>
        </div>
      </div>
    </div>
  );
}
