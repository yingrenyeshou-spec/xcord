// Wiki 記事表示。GET /api/wiki/[slug] を読む。
"use client";
import Link from "next/link";
import { useParams } from "next/navigation";
import useSWR from "swr";
import { BookOpen, Eye, History, Pencil } from "lucide-react";
import { renderAiMarkdown } from "@/lib/aiMarkdown";
import { formatWikiDateTime, wikiFetcher, type WikiPageDetail } from "../wikiTypes";

export default function WikiArticlePage() {
  const params = useParams();
  const slug = typeof params?.slug === "string" ? params.slug : "";
  const { data, error } = useSWR<WikiPageDetail>(
    slug ? `/api/wiki/${encodeURIComponent(slug)}` : null,
    wikiFetcher,
  );

  return (
    <div className="mx-auto max-w-2xl px-4 py-4">
      {error ? (
        <p className="mt-4 text-sm text-muted">
          {(error as any)?.status === 404 ? "記事が見つかりませんでした" : "読み込みに失敗しました"}
        </p>
      ) : !data ? (
        <p className="mt-4 text-sm text-muted">読み込み中…</p>
      ) : (
        <>
          <div className="flex items-start gap-2">
            <BookOpen size={20} className="mt-0.5 shrink-0" />
            <h1 className="flex-1 text-xl font-bold break-words">{data.title}</h1>
            {data.status === "draft" && (
              <span className="shrink-0 rounded-full bg-amber-500/15 text-amber-500 text-xs font-bold px-2 py-0.5">
                下書き
              </span>
            )}
          </div>

          {data.summary && <p className="mt-2 text-sm text-secondary">{data.summary}</p>}

          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted">
            <span className="inline-flex items-center gap-1">
              <Eye size={13} />
              {data.viewCount.toLocaleString("ja-JP")}
            </span>
            <span>{data.content.length.toLocaleString("ja-JP")}文字</span>
            <span>最終更新 {formatWikiDateTime(data.updatedAt)}</span>
            <span>作成 {data.author?.displayName ?? ""}</span>
            {data.lastEditor && data.lastEditor.id !== data.author?.id && (
              <span>最終編集 {data.lastEditor.displayName}</span>
            )}
          </div>

          <div className="mt-3 flex gap-2">
            <Link
              href={`/wiki/${encodeURIComponent(data.slug)}/edit`}
              className="inline-flex items-center gap-1 rounded-full border border-app px-3 py-1.5 text-sm font-bold hover:bg-tertiary"
            >
              <Pencil size={14} />
              編集
            </Link>
            <Link
              href={`/wiki/${encodeURIComponent(data.slug)}/history`}
              className="inline-flex items-center gap-1 rounded-full border border-app px-3 py-1.5 text-sm font-bold hover:bg-tertiary"
            >
              <History size={14} />
              履歴
            </Link>
          </div>

          <div className="mt-4 rounded-xl border border-app bg-secondary px-4 py-3 text-sm leading-relaxed break-words">
            {renderAiMarkdown(data.content)}
          </div>
        </>
      )}
    </div>
  );
}
