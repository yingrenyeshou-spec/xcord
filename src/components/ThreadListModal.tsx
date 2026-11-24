"use client";
import { useRef, useState } from "react";
import useSWR from "swr";
import { X, MessagesSquare, Archive, ArchiveRestore } from "lucide-react";
import { formatClockTime } from "@/lib/utils";
import { useModalDialog } from "@/hooks/useModalDialog";

const fetcher = (url: string) => fetch(url).then((r) => r.json());

// チャンネルのスレッド一覧モーダル（B-49）。名前・元メッセージの投稿者・
// 件数・最終活動・アーカイブ状態を出す。行をタップするとスレッドへ移動。
export default function ThreadListModal({ serverId, channelId, channelName, meId, canManage, onOpen, onClose }: {
  serverId: string;
  channelId: string;
  channelName: string;
  meId?: string;
  canManage?: boolean;
  onOpen: (threadId: string) => void;
  onClose: () => void;
}) {
  const { data, mutate } = useSWR<any[]>(`/api/servers/${serverId}/channels/${channelId}/threads`, fetcher);
  const threads = Array.isArray(data) ? data : [];
  // ピン留めモーダル（11-17 #41）と同じ形：fetcher は r.ok を見ないため
  // {error} が返る。失敗時は空表示にせずエラー表示を出す。
  const threadsError = !Array.isArray(data) && (data as any)?.error ? String((data as any).error) : null;
  const loadingThreads = !data && !threadsError;
  const [busyId, setBusyId] = useState<string | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  // D4: Esc閉じ・フォーカストラップ・フォーカス復帰を共通フックへ統一。
  useModalDialog({ onClose, panelRef });

  const toast = (text: string) => {
    window.dispatchEvent(new CustomEvent("app:toast", { detail: { text, kind: "discord" } }));
  };

  const toggleArchive = async (t: any) => {
    if (busyId) return;
    setBusyId(t.id);
    try {
      const res = await fetch(`/api/servers/${serverId}/channels/${channelId}/threads/${t.id}/archive`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ archived: !t.archivedAt }),
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        toast((errData as any)?.error || "アーカイブの切り替えに失敗しました。");
        return;
      }
      void mutate();
    } catch {
      toast("アーカイブの切り替えに失敗しました。");
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="modal-overlay fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" onClick={onClose}>
      <div ref={panelRef} tabIndex={-1} role="dialog" aria-modal="true" aria-label="スレッド一覧" className="modal-panel card w-full max-w-lg max-h-[80vh] overflow-y-auto p-4" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between mb-3">
          <h2 className="font-bold text-lg flex items-center gap-2">
            <MessagesSquare size={18} /> #{channelName} のスレッド
          </h2>
          <button className="text-muted hover:text-primary p-1" onClick={onClose} aria-label="閉じる"><X size={18} /></button>
        </div>
        {threadsError ? (
          <div className="text-sm text-red-400">
            スレッド一覧の読み込みに失敗しました
            <button className="underline ml-2" onClick={() => void mutate()}>再読み込み</button>
          </div>
        ) : loadingThreads ? (
          <div className="space-y-2" aria-label="読み込み中">
            {[0, 1, 2].map((i) => (
              <div key={i} className="border border-app rounded-lg p-3 animate-pulse">
                <div className="h-4 w-2/3 bg-tertiary rounded" />
                <div className="h-3 w-1/2 bg-tertiary rounded mt-2" />
              </div>
            ))}
          </div>
        ) : threads.length === 0 ? (
          <div className="text-sm text-muted">
            まだスレッドがありません。メッセージを右クリックして「スレッドを作成」から作れます。
          </div>
        ) : (
          <div className="space-y-2">
            {threads.map((t: any) => (
              <div
                key={t.id}
                className={`border border-app rounded-lg p-3 cursor-pointer hover:bg-tertiary ${t.archivedAt ? "opacity-60" : ""}`}
                onClick={() => { onOpen(t.id); onClose(); }}
              >
                <div className="flex items-center gap-2">
                  <span className="font-medium truncate">{t.name}</span>
                  {t.archivedAt && (
                    <span className="text-[10px] font-bold bg-tertiary text-muted rounded px-1.5 py-px shrink-0 flex items-center gap-1">
                      <Archive size={10} /> アーカイブ済み
                    </span>
                  )}
                  {(t.createdById === meId || canManage) && (
                    <button
                      className="ml-auto text-xs text-muted hover:text-primary shrink-0 flex items-center gap-1 disabled:opacity-50"
                      title={t.archivedAt ? "アーカイブを解除" : "アーカイブする"}
                      disabled={busyId === t.id}
                      onClick={(e) => { e.stopPropagation(); void toggleArchive(t); }}
                    >
                      {t.archivedAt ? <ArchiveRestore size={13} /> : <Archive size={13} />}
                      {t.archivedAt ? "復活" : "アーカイブ"}
                    </button>
                  )}
                </div>
                <div className="text-xs text-muted mt-1 truncate">
                  {t.rootMessage ? `${t.rootMessage.user?.displayName || "ユーザー"}：${t.rootMessage.content}` : ""}
                </div>
                <div className="text-xs text-muted mt-0.5">
                  {t.messageCount}件のメッセージ
                  {t.lastMessageAt ? ` · 最終活動 ${formatClockTime(t.lastMessageAt)}` : ""}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
