"use client";

import { CornerUpLeft, Paperclip, X } from "lucide-react";
import Avatar from "@/components/Avatar";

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
  // 2026-12-07 連続スイープ 0541 #10: 返信の墓石。返信先が削除済み／期限切れで
  // 解決できない場合、サーバーは { id, deleted: true } / { id, expired: true }
  // を返す。ジャンプ先が無いためボタンにせず、文言だけの1行表示にする。
  if (message.deleted || message.expired) {
    return (
      <div
        className={`reply-ref mb-0.5 flex w-full min-w-0 items-center gap-1.5 text-xs ${mine ? "text-white/80" : "text-muted"} ${className}`}
      >
        <span className="reply-ref-elbow" aria-hidden />
        <span className="truncate italic">{message.deleted ? "返信元のメッセージは削除されました" : "返信元のメッセージは期限切れです"}</span>
      </div>
    );
  }
  const author = getAuthor(message);
  // Discord風の1行表示：エルボー線 + 16pxアバター + 名前 + 本文（2行カードだったものを変更）。
  return (
    <button
      type="button"
      onClick={(e) => { e.stopPropagation(); onClick?.(); }}
      className={`reply-ref mb-0.5 flex w-full min-w-0 items-center gap-1.5 text-left text-xs ${onClick ? "cursor-pointer hover:opacity-80" : "cursor-default"} ${mine ? "text-white/80" : "text-muted"} ${className}`}
      aria-label={onClick ? "返信元のメッセージへ移動" : undefined}
    >
      <span className="reply-ref-elbow" aria-hidden />
      <Avatar src={author?.avatarUrl} name={author?.displayName || author?.username} size={16} />
      <span className={`shrink-0 font-medium ${mine ? "text-white" : "text-primary"}`}>{author?.displayName || author?.username || "返信先"}</span>
      <span className="truncate">{getPreview(message)}</span>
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
