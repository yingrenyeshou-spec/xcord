"use client";
// OGP リンクカード。取得中・取得失敗時はホスト名だけの簡易チップにフォールバックする。
import useSWR from "swr";
import { ExternalLink } from "lucide-react";
import LinkChip from "./LinkChip";

const fetcher = (url: string) => fetch(url).then((r) => r.json());

function safeHostname(raw: string): string {
  try {
    return new URL(raw).hostname;
  } catch {
    return raw;
  }
}

export default function OgpCard({ url }: { url: string }) {
  const { data } = useSWR(`/api/ogp?url=${encodeURIComponent(url)}`, fetcher, {
    revalidateOnFocus: false,
    dedupingInterval: 60_000,
  });
  const ogp = data && !data.error ? data : null;
  if (!ogp || (!ogp.title && !ogp.description && !ogp.image)) {
    return <LinkChip url={url} />;
  }
  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      onClick={(e) => e.stopPropagation()}
      className="mt-2 flex max-w-[520px] items-stretch gap-3 overflow-hidden rounded-xl border border-app bg-secondary hover:bg-tertiary/60 transition-colors"
    >
      {ogp.image && (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={ogp.image} alt="" className="w-28 shrink-0 object-cover bg-tertiary" />
      )}
      <span className="min-w-0 flex-1 py-2 pr-3">
        <span className="block truncate text-sm font-semibold">{ogp.title || ogp.siteName || url}</span>
        {ogp.description && (
          <span className="mt-0.5 block text-xs text-muted line-clamp-2">{ogp.description}</span>
        )}
        <span className="mt-1 flex items-center gap-1 text-[11px] text-muted">
          <ExternalLink size={11} />
          {ogp.siteName || safeHostname(url)}
        </span>
      </span>
    </a>
  );
}
