"use client";
import { useRef } from "react";
import useSWR from "swr";
import { X } from "lucide-react";
import { formatClockTime } from "@/lib/utils";
import { useModalDialog } from "@/hooks/useModalDialog";

const fetcher = (url: string) => fetch(url).then((r) => r.json());

// 投稿の編集履歴モーダル（B-46）。現在の投稿が一番上、その下に
// 編集前のバージョンを新しい順で並べる。
export default function EditHistoryModal({ postId, currentContent, currentImages, onClose }: {
  postId: string;
  currentContent: string;
  currentImages?: string[];
  onClose: () => void;
}) {
  const { data } = useSWR<any[]>(`/api/posts/${postId}/edits`, fetcher);
  const edits = Array.isArray(data) ? data : [];
  const panelRef = useRef<HTMLDivElement>(null);
  // D4: Esc閉じ・フォーカストラップ・フォーカス復帰を共通フックへ統一。
  useModalDialog({ onClose, panelRef });

  return (
    <div className="modal-overlay fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" onClick={onClose}>
      <div ref={panelRef} tabIndex={-1} role="dialog" aria-modal="true" aria-label="編集履歴" className="modal-panel card w-full max-w-lg max-h-[80vh] overflow-y-auto p-4" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between mb-3">
          <h2 className="font-bold text-lg">編集履歴</h2>
          <button className="text-muted hover:text-primary p-1" onClick={onClose} aria-label="閉じる"><X size={18} /></button>
        </div>
        <div className="space-y-3">
          <div className="border border-app rounded-lg p-3">
            <div className="text-xs text-muted mb-1">現在のバージョン</div>
            <p className="whitespace-pre-wrap break-words text-sm">{currentContent || "（本文なし）"}</p>
            {currentImages && currentImages.length > 0 && (
              <div className="text-xs text-muted mt-1">画像 {currentImages.length}枚</div>
            )}
          </div>
          {edits.length === 0 ? (
            <div className="text-sm text-muted">過去のバージョンはありません。</div>
          ) : (
            edits.map((e: any) => (
              <div key={e.id} className="border border-app rounded-lg p-3">
                <div className="text-xs text-muted mb-1">
                  {formatClockTime(e.editedAt, true)}
                  {e.editor?.displayName ? ` · ${e.editor.displayName} が編集` : ""}
                </div>
                <p className="whitespace-pre-wrap break-words text-sm">{e.content || "（本文なし）"}</p>
                {e.images?.length > 0 && (
                  <div className="text-xs text-muted mt-1">画像 {e.images.length}枚</div>
                )}
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
