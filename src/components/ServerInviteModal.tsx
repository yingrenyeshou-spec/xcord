"use client";
import { useState } from "react";
import useSWR from "swr";
import { Link2, Copy, Check, RefreshCcw, Globe, Lock } from "lucide-react";

const fetcher = (url: string) => fetch(url).then((r) => r.json());

// 招待リンクの表示/コピー/再生成、および(オーナーのみ)公開・非公開の切り替えを行うモーダル。
export default function ServerInviteModal({ serverId, onClose }: { serverId: string; onClose: () => void }) {
  const { data, error, mutate } = useSWR(`/api/servers/${serverId}/invite`, fetcher);
  const [copied, setCopied] = useState(false);
  const [regenerating, setRegenerating] = useState(false);
  const [togglingPublic, setTogglingPublic] = useState(false);
  const [actionError, setActionError] = useState("");

  const link = data?.code && typeof window !== "undefined" ? `${window.location.origin}/${data.code}` : "";

  const copyLink = async () => {
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // クリップボードAPIが使えない環境向けフォールバック
      alert(link);
    }
  };

  const regenerate = async () => {
    if (!confirm("招待リンクを再生成しますか? 現在のリンクは使えなくなります。")) return;
    setRegenerating(true);
    setActionError("");
    try {
      const response = await fetch(`/api/servers/${serverId}/invite`, { method: "POST" });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "招待リンクを再生成できませんでした");
      await mutate();
    } catch (error) {
      setActionError(error instanceof Error ? error.message : "招待リンクを再生成できませんでした");
    } finally {
      setRegenerating(false);
    }
  };

  const togglePublic = async () => {
    if (!data) return;
    setTogglingPublic(true);
    setActionError("");
    try {
      const response = await fetch(`/api/servers/${serverId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isPublic: !data.isPublic }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "公開設定を変更できませんでした");
      await mutate();
    } catch (error) {
      setActionError(error instanceof Error ? error.message : "公開設定を変更できませんでした");
    } finally {
      setTogglingPublic(false);
    }
  };

  return (
    <div className="modal-overlay fixed inset-0 bg-black/60 flex items-center justify-center z-50" onClick={onClose}>
      <div className="modal-panel card w-96 max-w-[calc(100vw-2rem)] max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain" onClick={(e) => e.stopPropagation()}>
        <h3 className="font-bold mb-3 flex items-center gap-2"><Link2 size={18} /> 友達を招待</h3>

        {!data && !error && <div className="text-muted text-sm">読み込み中...</div>}
        {error && !data && (
          <div className="text-sm text-red-400">
            招待リンクの読み込みに失敗しました
            <button className="underline ml-2" onClick={() => void mutate()}>再試行</button>
          </div>
        )}
        {data?.error && <div className="text-muted text-sm">{data.error}</div>}
        {actionError && <div className="text-sm text-red-400 mb-3">{actionError}</div>}

        {data && !data.error && (
          <>
            <div className="flex items-center gap-2 mb-1">
              <input readOnly value={link} className="input flex-1 text-sm" onFocus={(e) => e.target.select()} />
              <button onClick={copyLink} className="btn shrink-0 flex items-center gap-1">
                {copied ? <Check size={14} /> : <Copy size={14} />} {copied ? "コピー済み" : "コピー"}
              </button>
            </div>
            <div className="text-xs text-muted mb-3">このリンクを知っている人は誰でもサーバーに参加できます</div>

            {data.isOwner && (
              <div className="space-y-3 border-t border-app pt-3 mt-1">
                <button onClick={regenerate} disabled={regenerating} className="btn-ghost text-xs flex items-center gap-1">
                  <RefreshCcw size={12} /> {regenerating ? "再生成中..." : "リンクを再生成する(既存のリンクは無効になります)"}
                </button>

                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-sm font-medium flex items-center gap-1">
                      {data.isPublic ? <Globe size={14} /> : <Lock size={14} />}
                      {data.isPublic ? "公開サーバー" : "非公開サーバー"}
                    </div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={data.isPublic}
                    onClick={togglePublic}
                    disabled={togglingPublic}
                    className={`w-11 h-6 rounded-full relative transition-colors shrink-0 ${data.isPublic ? "accent-bg" : "bg-tertiary"}`}
                    title="公開/非公開を切り替え"
                  >
                    <span className={`absolute top-0.5 left-0.5 w-5 h-5 bg-white rounded-full transition-transform ${data.isPublic ? "translate-x-5" : ""}`} />
                  </button>
                </div>
              </div>
            )}
          </>
        )}

        <div className="flex justify-end mt-4">
          <button className="btn-ghost" onClick={onClose}>閉じる</button>
        </div>
      </div>
    </div>
  );
}
