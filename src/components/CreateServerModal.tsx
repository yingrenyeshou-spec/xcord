"use client";
import { useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Image as ImageIcon, Loader2, X } from "lucide-react";
import { compressImage } from "@/lib/upload";
import { useModalDialog } from "@/hooks/useModalDialog";

// P1-8: サーバー作成モーダルの共通コンポーネント。
// 従来は ServerRail / MobileServerStrip (と発見ページの案内文) に
// 名前 + 公開トグルのみのコピペが 2 か所あり、アイコンアップロード・
// 説明文欄が無かった (API は description / iconUrl を受け付けるのに
// UI が送っていなかった)。ここに集約し、3 か所から使い回す。
export default function CreateServerModal({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated?: (server: any) => void;
}) {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [iconUrl, setIconUrl] = useState<string | null>(null);
  const [isPublic, setIsPublic] = useState(true);
  const [creating, setCreating] = useState(false);
  const [uploadingIcon, setUploadingIcon] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const iconInputRef = useRef<HTMLInputElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  // D4: Esc閉じ・フォーカストラップ・フォーカス復帰を共通フックへ統一。
  useModalDialog({ onClose, panelRef });

  const uploadIcon = async (file: File | null) => {
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      setError("アイコンには画像ファイルを選択してください");
      return;
    }
    setUploadingIcon(true);
    setError(null);
    try {
      const url = await compressImage(file, 512, 0.9, "servers");
      setIconUrl(url);
    } catch (e) {
      setError(e instanceof Error ? e.message : "アイコンのアップロードに失敗しました");
    } finally {
      setUploadingIcon(false);
    }
  };

  const createServer = async () => {
    if (!name.trim() || creating) return;
    setCreating(true);
    setError(null);
    try {
      const res = await fetch("/api/servers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: name.trim(),
          description: description.trim() || null,
          iconUrl: iconUrl || null,
          isPublic,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "サーバーを作成できませんでした");
      onCreated?.(data);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : "サーバーを作成できませんでした");
    } finally {
      setCreating(false);
    }
  };

  if (typeof document === "undefined") return null;

  return createPortal(
    <div className="modal-overlay fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4" onMouseDown={() => onClose()}>
      <div ref={panelRef} tabIndex={-1} role="dialog" aria-modal="true" aria-label="新しいサーバーを作成" className="modal-panel card w-full max-w-md shadow-2xl" onMouseDown={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-4 mb-5">
          <div>
            <h3 className="text-xl font-bold">新しいサーバーを作成</h3>
            <p className="text-sm text-muted mt-1">作成後、そのサーバーへ自動的に移動します。</p>
          </div>
          <button className="btn-ghost px-2" onClick={onClose} aria-label="閉じる">×</button>
        </div>

        <div className="flex items-center gap-3 mb-4">
          <input
            ref={iconInputRef}
            type="file"
            accept="image/*"
            hidden
            onChange={(e) => { uploadIcon(e.target.files?.[0] || null); e.currentTarget.value = ""; }}
          />
          <button
            type="button"
            onClick={() => iconInputRef.current?.click()}
            disabled={uploadingIcon}
            className="w-16 h-16 rounded-full accent-bg flex items-center justify-center text-white font-bold overflow-hidden shrink-0 hover:opacity-90 disabled:opacity-60"
            title="サーバーアイコンを選択"
          >
            {iconUrl ? (
              <img src={iconUrl} className="w-full h-full object-cover" alt="" />
            ) : uploadingIcon ? (
              <Loader2 size={20} className="animate-spin" />
            ) : (
              <ImageIcon size={20} />
            )}
          </button>
          <div className="text-xs text-muted">
            <div className="font-medium text-primary text-sm">サーバーアイコン</div>
            任意。画像を選択するとアップロードされます。
            {iconUrl && (
              <button onClick={() => setIconUrl(null)} className="block mt-1 text-red-400 hover:underline">
                アイコンを外す
              </button>
            )}
          </div>
        </div>

        <label className="block text-sm text-muted mb-1">サーバー名</label>
        <input
          className="input mb-4"
          placeholder="サーバー名"
          value={name}
          onChange={(e) => setName(e.target.value.slice(0, 50))}
          autoFocus
          onKeyDown={(e) => { if (e.key === "Enter") createServer(); }}
        />
        <label className="block text-sm text-muted mb-1">説明 (任意)</label>
        <textarea
          className="input mb-4 min-h-[64px] resize-y"
          placeholder="どんなサーバーかひとことで紹介しましょう"
          value={description}
          onChange={(e) => setDescription(e.target.value.slice(0, 200))}
        />
        <label className="flex items-start gap-3 text-sm text-muted mb-5 cursor-pointer rounded-xl border border-app p-3 hover:bg-tertiary/50">
          <input type="checkbox" className="toggle-switch mt-0.5" checked={isPublic} onChange={(e) => setIsPublic(e.target.checked)} />
          <span><span className="block text-primary font-medium">公開サーバー</span><span className="text-xs">「サーバーを探す」に表示され、他のユーザーが参加できます。</span></span>
        </label>
        {error && <div className="text-xs text-red-400 mb-4">{error}</div>}
        <div className="flex gap-2 justify-end">
          <button className="btn-ghost" onClick={onClose} disabled={creating}>キャンセル</button>
          <button className="btn min-w-20" onClick={createServer} disabled={!name.trim() || creating}>{creating ? "作成中…" : "作成"}</button>
        </div>
      </div>
    </div>,
    document.body
  );
}
