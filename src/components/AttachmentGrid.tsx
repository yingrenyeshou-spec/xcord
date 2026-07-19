"use client";
import { FileText } from "lucide-react";
import { getAttachmentKind, getAttachmentFileName } from "@/lib/attachments";

// チャンネル/DM/グループメッセージの添付(images配列)を、種類に応じて
// 画像はサムネイル、動画は再生プレイヤー、それ以外(HTML等)はダウンロードリンクとして表示する。
export default function AttachmentGrid({
  urls,
  maxSize = 220,
}: {
  urls: string[];
  maxSize?: number;
}) {
  if (!urls || urls.length === 0) return null;
  return (
    <div className="flex gap-1 flex-wrap mt-1">
      {urls.map((url, i) => {
        const kind = getAttachmentKind(url);
        if (kind === "image") {
          return (
            <img
              key={i}
              src={url}
              style={{ maxWidth: maxSize, maxHeight: maxSize }}
              className="rounded-lg object-cover"
              alt=""
            />
          );
        }
        if (kind === "video") {
          return (
            <video
              key={i}
              src={url}
              controls
              preload="metadata"
              style={{ maxWidth: maxSize, maxHeight: maxSize }}
              className="rounded-lg bg-black"
            />
          );
        }
        const name = getAttachmentFileName(url);
        return (
          <a
            key={i}
            href={url}
            target="_blank"
            rel="noopener noreferrer"
            className="flex items-center gap-2 px-3 py-2 rounded-lg border border-app bg-tertiary/50 hover:bg-tertiary text-xs max-w-[220px]"
            title={name}
          >
            <FileText size={16} className="shrink-0" />
            <span className="truncate">{name}</span>
          </a>
        );
      })}
    </div>
  );
}
