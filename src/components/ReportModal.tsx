"use client";
// 通報モーダル（投稿・ユーザー・チャンネルメッセージ共通）。
import { useRef, useState } from "react";
import { Flag } from "lucide-react";
import { useModalDialog } from "@/hooks/useModalDialog";

const REASONS = ["スパム", "嫌がらせ・いじめ", "不適切なコンテンツ", "なりすまし", "その他"];

export default function ReportModal({
  targetType,
  targetId,
  targetLabel,
  onClose,
}: {
  targetType: "post" | "user" | "channel_message";
  targetId: string;
  targetLabel: string;
  onClose: () => void;
}) {
  const [reason, setReason] = useState(REASONS[0]);
  const [details, setDetails] = useState("");
  const [saving, setSaving] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);
  // D4: Esc閉じ・フォーカストラップ・フォーカス復帰を共通フックへ統一。
  useModalDialog({ onClose, panelRef });

  const submit = async () => {
    if (saving) return;
    setSaving(true);
    // 2026-12-13 連続スイープ 0341 #20: 通信失敗 (fetch の throw) で
    // setSaving(false) に到達せず送信ボタンが固まっていた。
    // finally で必ず解除し、失敗時はトーストで知らせる。
    try {
      const res = await fetch("/api/reports", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ targetType, targetId, reason, details: details.trim() || null }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: (data as any)?.alreadyReported ? "既に通報済みです（対応中）。" : "通報を受け付けました。管理者が確認します。", kind: "discord" } }));
        onClose();
      } else {
        window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: (data as any)?.error || "通報の送信に失敗しました。", kind: "discord" } }));
      }
    } catch {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "通報の送信に失敗しました。通信状態を確認してください。", kind: "discord" } }));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="modal-overlay fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4" onClick={onClose}>
      <div ref={panelRef} tabIndex={-1} role="dialog" aria-modal="true" aria-label="通報する" className="modal-panel bg-secondary rounded-lg w-full max-w-sm p-4 space-y-3 max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain" onClick={(e) => e.stopPropagation()}>
        <div className="font-bold flex items-center gap-2"><Flag size={16} /> 通報する</div>
        <div className="text-sm text-muted truncate">{targetLabel}</div>
        <div>
          <label className="text-sm text-muted">理由</label>
          <select className="input mt-1" value={reason} onChange={(e) => setReason(e.target.value)}>
            {REASONS.map((r) => (
              <option key={r} value={r}>{r}</option>
            ))}
          </select>
        </div>
        <div>
          <label className="text-sm text-muted">詳細（任意）</label>
          <textarea className="input mt-1 min-h-[80px]" value={details} onChange={(e) => setDetails(e.target.value)} maxLength={500} placeholder="管理者への補足があれば書いてください" />
        </div>
        <div className="flex justify-end gap-2 pt-2">
          <button onClick={onClose} className="px-3 py-1.5 text-sm rounded hover:bg-tertiary">キャンセル</button>
          <button onClick={submit} disabled={saving} className="px-3 py-1.5 text-sm rounded accent-bg text-white disabled:opacity-50">通報する</button>
        </div>
      </div>
    </div>
  );
}
