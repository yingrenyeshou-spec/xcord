"use client";
import { Link2 } from "lucide-react";

export default function LinkChip({ url }: { url: string }) {
  let host = url;
  try {
    host = new URL(url).hostname.replace(/^www\./, "");
  } catch {}

  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      onClick={(e) => e.stopPropagation()}
      className="mt-1.5 flex items-center gap-2 max-w-sm rounded-lg border border-app bg-secondary/40 px-3 py-2 text-sm hover:bg-secondary/70 transition-colors"
    >
      <Link2 size={14} className="text-muted shrink-0" />
      <div className="min-w-0">
        <div className="truncate accent">{host}</div>
        <div className="truncate text-xs text-muted">{url}</div>
      </div>
    </a>
  );
}
