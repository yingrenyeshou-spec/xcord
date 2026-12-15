"use client";
// メッセージ転送モーダル（チャンネル／DM／グループDMへ転送する）。
// 2026-12-09 日次 #7: 送信元・送信先にグループDMを追加した。
// 既存のチャンネル画面は従来どおり { serverId, message } だけ渡す（後方互換）。
// DM画面は { sourceType: "dm", sourceId: 相手ID }、グループ画面は
// { sourceType: "group", sourceId: 会話ID } を渡す。
import { useRef, useState } from "react";
import useSWR from "swr";
import { useSession } from "next-auth/react";
import { Hash, Volume2, X, Forward } from "lucide-react";
import Avatar from "@/components/Avatar";
import { useModalDialog } from "@/hooks/useModalDialog";

const fetcher = (url: string) => fetch(url).then((r) => r.json());

export type ForwardSourceType = "channel" | "dm" | "group";

type Props = {
  serverId?: string;
  message: any;
  onClose: () => void;
  sourceType?: ForwardSourceType;
  sourceId?: string;
  // 2026-12-15 連続スイープ 0541 #10: スクショ防止中のグループ画面から
  // 開いた場合、本文プレビュー・転送先一覧も本体と同じくぼかす
  // (未指定の DM/チャンネル呼び出しは従来どおり)。
  screenshotProtection?: boolean;
  windowHidden?: boolean;
};

export default function ForwardMessageModal({ serverId, message, onClose, sourceType, sourceId, screenshotProtection, windowHidden }: Props) {
  const resolvedSourceType: ForwardSourceType = sourceType ?? "channel";
  const resolvedSourceId: string = sourceId ?? message.channelId ?? "";
  const { data: session } = useSession();
  const meId = (session?.user as any)?.id as string | undefined;
  const { data: server } = useSWR(serverId ? `/api/servers/${serverId}` : null, fetcher);
  const { data: dmConversations } = useSWR("/api/dm", fetcher);
  const { data: groups } = useSWR("/api/groups", fetcher);
  const channels: any[] = (server?.channels || []).filter((c: any) => c.type === "text" || c.type === "voice");
  // スレッドはサーバー詳細 API が別キー threads で返す。転送 API は同一
  // サーバー内の任意チャンネル（スレッド含む）を認めるため選択肢に入れる。
  // アーカイブ済みスレッドは転送先にできないので除く。
  const threads: any[] = (server?.threads || []).filter((t: any) => !t.archivedAt);
  // DM転送先：会話中の相手一覧。送信元と同じ DM へは転送しない。
  const dmTargets: any[] = (Array.isArray(dmConversations) ? dmConversations : [])
    .map((c: any) => c.partner)
    .filter((p: any) => p?.id && !(resolvedSourceType === "dm" && p.id === resolvedSourceId));
  // グループ転送先：参加中のグループ一覧。送信元と同じグループへは転送しない。
  const groupTargets: any[] = (Array.isArray(groups) ? groups : []).filter(
    (g: any) => g?.id && !(resolvedSourceType === "group" && g.id === resolvedSourceId)
  );
  const groupDisplayName = (g: any) => {
    if (g.name) return g.name;
    const others = (g.members || [])
      .filter((m: any) => m.userId !== meId)
      .map((m: any) => m.user?.displayName || m.user?.username)
      .filter(Boolean);
    return others.length > 0 ? others.join("、") : "グループDM";
  };
  const [targetId, setTargetId] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const panelRef = useRef<HTMLDivElement>(null);
  // D4: Esc閉じ・フォーカストラップ・フォーカス復帰を共通フックへ統一。
  useModalDialog({ onClose, panelRef });

  // DM／グループのメッセージは送信者が sender に入る（チャンネルは user）。
  const author = message.user ?? message.sender ?? {};
  const previewText =
    message.content || (message.images?.length ? `添付ファイル ${message.images.length}件` : message.imageUrl ? "画像" : "（内容なし）");

  const forward = async () => {
    if (!targetId || saving) return;
    setSaving(true);
    setError("");
    const [kind, id] = targetId.split(":");
    const body =
      kind === "channel" ? { channelId: id } : kind === "dm" ? { userId: id } : { groupId: id };
    const endpoint =
      resolvedSourceType === "channel"
        ? `/api/channels/${resolvedSourceId}/messages/${message.id}/forward`
        : resolvedSourceType === "dm"
          ? `/api/dm/${resolvedSourceId}/messages/${message.id}/forward`
          : `/api/groups/${resolvedSourceId}/messages/${message.id}/forward`;
    // 2026-12-13 日次 低優先d: 通信失敗 (fetch の reject) でも「転送中…」の
    // まま固まらないよう try/catch/finally で必ず saving を戻す。
    try {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error || "転送に失敗しました");
        return;
      }
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "転送しました", kind: "discord" } }));
      onClose();
    } catch {
      setError("転送に失敗しました。通信環境を確認して再度お試しください");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="modal-overlay fixed inset-0 z-50 flex items-center justify-center px-3" role="dialog" aria-modal="true">
      <div className="absolute inset-0 bg-black/60" onClick={onClose} />
      <div ref={panelRef} tabIndex={-1} className={`modal-panel relative w-full max-w-md bg-secondary border border-app rounded-xl shadow-2xl max-h-[calc(100dvh-2rem)] overflow-y-auto overflow-x-hidden overscroll-contain ${screenshotProtection ? "select-none" : ""}`} style={screenshotProtection && windowHidden ? { filter: "blur(10px)" } : undefined} onContextMenu={screenshotProtection ? (e) => e.preventDefault() : undefined}>
        <div className="flex items-center justify-between p-3 border-b border-app">
          <div className="font-bold flex items-center gap-2"><Forward size={16} /> メッセージを転送</div>
          <button onClick={onClose} className="text-muted hover:text-primary" aria-label="閉じる"><X size={18} /></button>
        </div>
        <div className="p-3 space-y-3">
          <div className="flex items-start gap-2 border border-app rounded-lg p-2 bg-tertiary/40">
            <Avatar src={author?.avatarUrl} name={author?.displayName || author?.username} size={32} className="shrink-0" />
            <div className="min-w-0">
              <div className="text-sm font-semibold truncate">{author?.displayName || author?.username}</div>
              <div className="text-sm text-muted break-words line-clamp-2">{previewText}</div>
            </div>
          </div>
          <div>
            <label className="text-sm text-muted">転送先</label>
            <select className="input mt-1" value={targetId} onChange={(e) => setTargetId(e.target.value)}>
              <option value="">転送先を選択</option>
              {channels.length > 0 && (
                <optgroup label="チャンネル">
                  {channels.map((c: any) => (
                    <option key={c.id} value={`channel:${c.id}`}>{c.type === "voice" ? "🔊 " : "# "}{c.name}</option>
                  ))}
                  {threads.map((t: any) => (
                    <option key={t.id} value={`channel:${t.id}`}>🧵 {t.name}</option>
                  ))}
                </optgroup>
              )}
              {dmTargets.length > 0 && (
                <optgroup label="ダイレクトメッセージ">
                  {dmTargets.map((p: any) => (
                    <option key={p.id} value={`dm:${p.id}`}>{p.displayName || p.username}</option>
                  ))}
                </optgroup>
              )}
              {groupTargets.length > 0 && (
                <optgroup label="グループDM">
                  {groupTargets.map((g: any) => (
                    <option key={g.id} value={`group:${g.id}`}>{groupDisplayName(g)}</option>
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
