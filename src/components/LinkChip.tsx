"use client";
import { Link2 } from "lucide-react";
import { SAFE_LINK_ATTRS, safeHref } from "@/lib/safeHref";

export default function LinkChip({ url }: { url: string }) {
  // セキュリティ: 本文中の URL はユーザー入力なので、http(s) 以外
  // (javascript: 等) を弾いてから href に入れる。
  const href = safeHref(url);
  let host = url;
  try {
    host = new URL(url).hostname.replace(/^www\./, "");
  } catch {}
  if (!href) {
    return (
      <div className="mt-1.5 flex items-center gap-2 max-w-sm rounded-lg border border-app bg-secondary/40 px-3 py-2 text-sm">
        <Link2 size={14} className="text-muted shrink-0" />
        <div className="min-w-0">
          <div className="truncate text-xs text-muted">{url}</div>
        </div>
      </div>
    );
  }

  return (
    <a
      href={href}
      {...SAFE_LINK_ATTRS}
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
