"use client";

import { CornerUpLeft, Paperclip, X } from "lucide-react";

function getAuthor(message: any) {
  return message?.sender || message?.user || null;
}

function getPreview(message: any) {
  const text = String(message?.content || "").trim();
  if (text) return text.slice(0, 120);
  const imageCount = Array.isArray(message?.images) ? message.images.length : 0;
  if (imageCount > 0) return `添付ファイル ${imageCount}件`;
  return "メッセージ";
}

export function ReplyReference({ message, mine = false, className = "", onClick }: { message: any; mine?: boolean; className?: string; onClick?: () => void }) {
  if (!message) return null;
  const author = getAuthor(message);
  return (
    <button
      type="button"
      onClick={(e) => { e.stopPropagation(); onClick?.(); }}
      className={`mb-1.5 w-full text-left rounded-xl border-l-2 px-2 py-1 text-xs transition-colors ${onClick ? "cursor-pointer hover:bg-tertiary" : "cursor-default"} ${mine ? "border-white/50 bg-white/10 text-white/90" : "border-[var(--accent)] bg-tertiary/60 text-muted"} ${className}`}
      aria-label={onClick ? "返信元のメッセージへ移動" : undefined}
    >
      <div className={`flex items-center gap-1 font-medium ${mine ? "text-white" : "text-primary"}`}>
        <CornerUpLeft size={12} />
        <span className="truncate">{author?.displayName || author?.username || "返信先"}</span>
      </div>
      <div className={`truncate ${mine ? "text-white/80" : "text-muted"}`}>{getPreview(message)}</div>
    </button>
  );
}

export function ReplyComposerBanner({ message, onClear }: { message: any; onClear: () => void }) {
  if (!message) return null;
  const author = getAuthor(message);
  const imageCount = Array.isArray(message?.images) ? message.images.length : 0;
  return (
    <div className="flex items-start justify-between gap-3 rounded-2xl border border-app bg-secondary/70 px-3 py-2">
      <div className="min-w-0">
        <div className="flex items-center gap-1 text-xs font-medium accent">
          <CornerUpLeft size={12} />
          <span>{author?.displayName || author?.username || "返信先"} に返信</span>
        </div>
        <div className="text-sm text-muted truncate">{getPreview(message)}</div>
        {imageCount > 0 && (
          <div className="mt-1 inline-flex items-center gap-1 text-[11px] text-muted">
            <Paperclip size={11} />
            <span>添付ファイル {imageCount}件</span>
          </div>
        )}
      </div>
      <button onClick={onClear} className="shrink-0 text-muted hover:text-primary" title="返信をキャンセル">
        <X size={16} />
      </button>
    </div>
  );
}
