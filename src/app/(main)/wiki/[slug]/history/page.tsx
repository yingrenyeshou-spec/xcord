// Wiki 履歴。GET /api/wiki/[slug]/revisions、
// 各版の表示は GET /api/wiki/[slug]/revisions/[id]、
// 復元は POST /api/wiki/[slug]/revert。
"use client";
import { useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import useSWR from "swr";
import { History, RotateCcw, X } from "lucide-react";
import { renderAiMarkdown } from "@/lib/aiMarkdown";
import {
  formatWikiDateTime,
  wikiFetcher,
  type WikiRevision,
  type WikiRevisionDetail,
} from "../../wikiTypes";

export default function WikiHistoryPage() {
  const params = useParams();
  const router = useRouter();
  const slug = typeof params?.slug === "string" ? params.slug : "";
  const { data, error, mutate } = useSWR<{ revisions: WikiRevision[] }>(
    slug ? `/api/wiki/${encodeURIComponent(slug)}/revisions` : null,
    wikiFetcher,
  );

  const [viewing, setViewing] = useState<WikiRevisionDetail | null>(null);
  const [viewingId, setViewingId] = useState<string | null>(null);
  const [viewError, setViewError] = useState("");
  const [revertingId, setRevertingId] = useState<string | null>(null);
  const [revertError, setRevertError] = useState("");

  const revisions: WikiRevision[] = Array.isArray(data?.revisions) ? data.revisions : [];

  async function viewRevision(id: string) {
    setViewingId(id);
    setViewError("");
    try {
      const res: WikiRevisionDetail = await wikiFetcher(
        `/api/wiki/${encodeURIComponent(slug)}/revisions/${encodeURIComponent(id)}`,
      );
      setViewing(res);
    } catch {
      setViewError("この版を表示できませんでした");
    } finally {
      setViewingId(null);
    }
  }

  async function revertRevision(id: string) {
    if (!window.confirm("この版の内容に戻しますか？現在の内容は履歴に残ります。")) return;
    setRevertingId(id);
    setRevertError("");
    try {
      const r = await fetch(`/api/wiki/${encodeURIComponent(slug)}/revert`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ revisionId: id }),
      });
      const res = await r.json().catch(() => null);
      if (!r.ok) {
        setRevertError(res?.error || res?.message || `戻せませんでした (${r.status})`);
        return;
      }
      await mutate();
      router.push(`/wiki/${encodeURIComponent(slug)}`);
    } catch {
      setRevertError("戻せませんでした");
    } finally {
      setRevertingId(null);
    }
  }

  return (
    <div className="mx-auto max-w-2xl px-4 py-4">
      <div className="flex items-center gap-2">
        <History size={20} />
        <h1 className="text-xl font-bold">履歴</h1>
        <span className="flex-1" />
        <Link
          href={`/wiki/${encodeURIComponent(slug)}`}
          className="text-sm font-bold text-accent"
        >
          記事へ戻る
        </Link>
      </div>

      {error ? (
        <p className="mt-4 text-sm text-muted">読み込みに失敗しました</p>
      ) : !data ? (
        <p className="mt-4 text-sm text-muted">読み込み中…</p>
      ) : revisions.length === 0 ? (
        <p className="mt-4 text-sm text-muted">履歴がありません</p>
      ) : (
        <ul className="mt-4 space-y-2">
          {revisions.map((rev) => (
            <li
              key={rev.id}
              className="rounded-xl border border-app bg-secondary px-4 py-3"
            >
              <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-sm">
                <span className="font-semibold">{rev.editor?.displayName ?? ""}</span>
                <span
                  className={`text-xs font-bold ${
                    rev.charsAdded > 0 ? "text-green-500" : rev.charsAdded < 0 ? "text-red-400" : "text-muted"
                  }`}
                >
                  {rev.charsAdded > 0 ? `+${rev.charsAdded}` : rev.charsAdded}文字
                </span>
                <span className="text-xs text-muted">{formatWikiDateTime(rev.createdAt)}</span>
              </div>
              {rev.editSummary && (
                <p className="mt-1 text-xs text-muted">{rev.editSummary}</p>
              )}
              <div className="mt-2 flex gap-2">
                <button
                  type="button"
                  onClick={() => viewRevision(rev.id)}
                  disabled={viewingId === rev.id}
                  className="rounded-full border border-app px-3 py-1 text-xs font-bold hover:bg-tertiary disabled:opacity-50"
                >
                  {viewingId === rev.id ? "読み込み中…" : "表示"}
                </button>
                <button
                  type="button"
                  onClick={() => revertRevision(rev.id)}
                  disabled={revertingId === rev.id}
                  className="inline-flex items-center gap-1 rounded-full border border-app px-3 py-1 text-xs font-bold hover:bg-tertiary disabled:opacity-50"
                >
                  <RotateCcw size={12} />
                  {revertingId === rev.id ? "戻しています…" : "この版に戻す"}
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}

      {viewError && <p className="mt-4 text-sm text-red-400">{viewError}</p>}
      {revertError && <p className="mt-4 text-sm text-red-400">{revertError}</p>}

      {viewing && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/60 p-4"
          onClick={() => setViewing(null)}
        >
          <div
            className="max-h-[80vh] w-full max-w-2xl overflow-y-auto rounded-2xl bg-primary border border-app p-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-2">
              <span className="text-sm font-bold">
                {viewing.editor?.displayName ?? ""} / {formatWikiDateTime(viewing.createdAt)}
              </span>
              <span className="flex-1" />
              <button
                type="button"
                onClick={() => setViewing(null)}
                aria-label="閉じる"
                className="rounded-full p-1 hover:bg-tertiary"
              >
                <X size={18} />
              </button>
            </div>
            {viewing.editSummary && (
              <p className="mt-1 text-xs text-muted">{viewing.editSummary}</p>
            )}
            <div className="mt-3 text-sm leading-relaxed break-words">
              {renderAiMarkdown(viewing.content)}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
