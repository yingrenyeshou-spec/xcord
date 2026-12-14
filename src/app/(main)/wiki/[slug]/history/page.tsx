// Wiki 履歴。GET /api/wiki/[slug]/revisions?cursor=&limit=、
// 各版の表示は GET /api/wiki/[slug]/revisions/[id]、
// 復元は POST /api/wiki/[slug]/revert。
"use client";
import { useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import useSWR from "swr";
import { History, RotateCcw, X } from "lucide-react";
import { renderAiMarkdown } from "@/lib/aiMarkdown";
import { useMe } from "@/hooks/useSharedData";
import { diffLines, type DiffLine } from "@/lib/wikiDiff";
import {
  formatWikiDateTime,
  wikiFetcher,
  type WikiRevision,
  type WikiRevisionDetail,
  type WikiRevisionsResponse,
} from "../../wikiTypes";

const PAGE_LIMIT = 20;

// 長い共通部分は折りたたみ、変更箇所の前後 3行だけ表示する。
function renderFoldedDiff(lines: DiffLine[]) {
  const rows: React.ReactNode[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (line.type === "same") {
      let j = i;
      while (j < lines.length && lines[j].type === "same") j++;
      const run = lines.slice(i, j);
      if (run.length > 6) {
        run.slice(0, 3).forEach((l, k) => {
          rows.push(
            <div key={`${i}-a${k}`} className="px-2 py-0.5 whitespace-pre-wrap break-words text-muted">
              {"  "}
              {l.text || " "}
            </div>,
          );
        });
        rows.push(
          <div key={`${i}-fold`} className="px-2 py-0.5 text-xs text-muted">
            … {run.length - 6}行省略
          </div>,
        );
        run.slice(-3).forEach((l, k) => {
          rows.push(
            <div key={`${i}-b${k}`} className="px-2 py-0.5 whitespace-pre-wrap break-words text-muted">
              {"  "}
              {l.text || " "}
            </div>,
          );
        });
      } else {
        run.forEach((l, k) => {
          rows.push(
            <div key={`${i}-${k}`} className="px-2 py-0.5 whitespace-pre-wrap break-words text-muted">
              {"  "}
              {l.text || " "}
            </div>,
          );
        });
      }
      i = j;
    } else {
      const sign = line.type === "add" ? "+" : "−";
      rows.push(
        <div
          key={i}
          className={`px-2 py-0.5 whitespace-pre-wrap break-words ${
            line.type === "add" ? "bg-green-500/10 text-ok" : "bg-red-500/10 text-error"
          }`}
        >
          {sign} {line.text || " "}
        </div>,
      );
      i++;
    }
  }
  return <div className="font-mono text-xs leading-relaxed">{rows}</div>;
}

export default function WikiHistoryPage() {
  const params = useParams();
  const router = useRouter();
  const slug = typeof params?.slug === "string" ? params.slug : "";
  const { data: me } = useMe();
  const [extraRevisions, setExtraRevisions] = useState<WikiRevision[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [totalCount, setTotalCount] = useState<number | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadMoreError, setLoadMoreError] = useState(false);

  const { data, error, mutate } = useSWR<WikiRevisionsResponse>(
    slug ? `/api/wiki/${encodeURIComponent(slug)}/revisions?limit=${PAGE_LIMIT}` : null,
    async (url: string) => {
      const res: WikiRevisionsResponse = await wikiFetcher(url);
      setExtraRevisions([]);
      setNextCursor(res?.nextCursor ?? null);
      setTotalCount(typeof res?.totalCount === "number" ? res.totalCount : null);
      setLoadMoreError(false);
      return res;
    },
  );

  const [viewing, setViewing] = useState<WikiRevisionDetail | null>(null);
  const [viewingId, setViewingId] = useState<string | null>(null);
  const [viewError, setViewError] = useState("");
  const [modalTab, setModalTab] = useState<"diff" | "full">("diff");
  const [prevContent, setPrevContent] = useState<string | null | undefined>(undefined);
  const [prevLoading, setPrevLoading] = useState(false);
  const [isFirstVersion, setIsFirstVersion] = useState(false);
  const [confirmRevert, setConfirmRevert] = useState<WikiRevision | null>(null);
  const [revertingId, setRevertingId] = useState<string | null>(null);
  const [revertError, setRevertError] = useState("");

  const revisions: WikiRevision[] = [
    ...(Array.isArray(data?.revisions) ? data.revisions : []),
    ...extraRevisions,
  ];
  const total = totalCount ?? revisions.length;
  const versionOf = (index: number) => total - index;

  async function loadMore() {
    if (!nextCursor || loadingMore) return;
    setLoadingMore(true);
    setLoadMoreError(false);
    try {
      const res: WikiRevisionsResponse = await wikiFetcher(
        `/api/wiki/${encodeURIComponent(slug)}/revisions?limit=${PAGE_LIMIT}&cursor=${encodeURIComponent(nextCursor)}`,
      );
      const more: WikiRevision[] = Array.isArray(res?.revisions) ? res.revisions : [];
      setExtraRevisions((prev) => [...prev, ...more]);
      setNextCursor(res?.nextCursor ?? null);
      if (typeof res?.totalCount === "number") setTotalCount(res.totalCount);
    } catch {
      setLoadMoreError(true);
    } finally {
      setLoadingMore(false);
    }
  }

  async function viewRevision(id: string) {
    setViewingId(id);
    setViewError("");
    setModalTab("diff");
    setPrevContent(undefined);
    setIsFirstVersion(false);
    try {
      const res: WikiRevisionDetail = await wikiFetcher(
        `/api/wiki/${encodeURIComponent(slug)}/revisions/${encodeURIComponent(id)}`,
      );
      setViewing(res);
      const idx = revisions.findIndex((r) => r.id === id);
      const prev = idx >= 0 ? revisions[idx + 1] : undefined;
      if (prev) {
        setPrevLoading(true);
        try {
          const prevDetail: WikiRevisionDetail = await wikiFetcher(
            `/api/wiki/${encodeURIComponent(slug)}/revisions/${encodeURIComponent(prev.id)}`,
          );
          setPrevContent(prevDetail.content);
        } catch {
          setPrevContent(null);
        } finally {
          setPrevLoading(false);
        }
      } else if (!nextCursor) {
        // これより古い版がない = 初版。
        setIsFirstVersion(true);
        setPrevContent(null);
      } else {
        // まだ読み込んでいない古い版がある。
        setPrevContent(null);
      }
    } catch {
      setViewError("この版を表示できませんでした");
    } finally {
      setViewingId(null);
    }
  }

  function closeModal() {
    setViewing(null);
    setPrevContent(undefined);
    setIsFirstVersion(false);
  }

  async function revertRevision(id: string) {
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
      setConfirmRevert(null);
    }
  }

  return (
    <div className="flex-1 min-h-0 w-full overflow-y-auto"><div className="mx-auto max-w-5xl px-4 py-4">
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

      {!me && (
        <p className="mt-3 text-sm text-muted">
          <Link href="/login" className="font-bold text-accent">
            ログイン
          </Link>
          すると、過去の版に戻すことができます。
        </p>
      )}

      {error ? (
        <p className="mt-4 text-sm text-muted">読み込みに失敗しました</p>
      ) : !data ? (
        <p className="mt-4 text-sm text-muted">読み込み中…</p>
      ) : revisions.length === 0 ? (
        <p className="mt-4 text-sm text-muted">履歴がありません</p>
      ) : (
        <>
          <ul className="mt-4 space-y-2">
            {revisions.map((rev, idx) => (
              <li
                key={rev.id}
                className="rounded-xl border border-app bg-secondary px-4 py-3"
              >
                <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-sm">
                  <span className="font-bold">第{versionOf(idx)}版</span>
                  <span className="font-semibold">{rev.editor?.displayName ?? ""}</span>
                  <span
                    className={`text-xs font-bold ${
                      rev.charsAdded > 0
                        ? "text-ok"
                        : rev.charsAdded < 0
                          ? "text-error"
                          : "text-muted"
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
                    className="rounded-full border border-app px-4 py-2.5 text-xs font-bold hover:bg-tertiary disabled:opacity-50"
                  >
                    {viewingId === rev.id ? "読み込み中…" : "表示"}
                  </button>
                  {me && (
                    <button
                      type="button"
                      onClick={() => setConfirmRevert(rev)}
                      disabled={revertingId === rev.id}
                      className="inline-flex items-center gap-1 rounded-full border border-app px-4 py-2.5 text-xs font-bold hover:bg-tertiary disabled:opacity-50"
                    >
                      <RotateCcw size={12} />
                      {revertingId === rev.id ? "戻しています…" : "この版に戻す"}
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ul>
          {loadMoreError && (
            <p className="mt-4 text-sm text-error">読み込みに失敗しました。もう一度お試しください</p>
          )}
          {nextCursor && (
            <button
              type="button"
              onClick={loadMore}
              disabled={loadingMore}
              className="mt-4 w-full rounded-full border border-app py-2.5 text-sm font-bold hover:bg-tertiary disabled:opacity-50"
            >
              {loadingMore ? "読み込み中…" : "もっと見る"}
            </button>
          )}
        </>
      )}

      {viewError && <p className="mt-4 text-sm text-error">{viewError}</p>}
      {revertError && <p className="mt-4 text-sm text-error">{revertError}</p>}

      {viewing && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/60 p-4"
          onClick={closeModal}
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
                onClick={closeModal}
                aria-label="閉じる"
                className="rounded-full p-2.5 hover:bg-tertiary"
              >
                <X size={18} />
              </button>
            </div>
            {viewing.editSummary && (
              <p className="mt-1 text-xs text-muted">{viewing.editSummary}</p>
            )}

            <div className="mt-3 flex rounded-full border border-app overflow-hidden text-xs font-bold w-fit">
              <button
                type="button"
                onClick={() => setModalTab("diff")}
                aria-pressed={modalTab === "diff"}
                className={`px-4 py-2.5 ${modalTab === "diff" ? "bg-[var(--accent-btn)] text-white" : ""}`}
              >
                差分
              </button>
              <button
                type="button"
                onClick={() => setModalTab("full")}
                aria-pressed={modalTab === "full"}
                className={`px-4 py-2.5 ${modalTab === "full" ? "bg-[var(--accent-btn)] text-white" : ""}`}
              >
                全文
              </button>
            </div>

            {modalTab === "diff" ? (
              <div className="mt-3">
                {prevLoading ? (
                  <p className="text-sm text-muted">差分を読み込み中…</p>
                ) : isFirstVersion ? (
                  <p className="text-sm text-muted">初版のため比較対象がありません</p>
                ) : prevContent === null ? (
                  <p className="text-sm text-muted">
                    前の版を表示するには「もっと見る」で古い版を読み込んでください
                  </p>
                ) : prevContent === undefined ? (
                  <p className="text-sm text-muted">差分を読み込み中…</p>
                ) : (
                  renderFoldedDiff(diffLines(prevContent, viewing.content))
                )}
              </div>
            ) : (
              <div className="flow-root mt-3 text-sm leading-relaxed break-words">
                {renderAiMarkdown(viewing.content)}
              </div>
            )}

            {me && (
              <button
                type="button"
                onClick={() => {
                  const rev = revisions.find((r) => r.id === viewing.id);
                  if (rev) setConfirmRevert(rev);
                }}
                className="mt-4 inline-flex items-center gap-1 rounded-full border border-app px-4 py-2.5 text-sm font-bold hover:bg-tertiary"
              >
                <RotateCcw size={14} />
                この版に戻す
              </button>
            )}
          </div>
        </div>
      )}

      {confirmRevert && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-md rounded-2xl bg-primary border border-app p-4">
            <div className="flex items-center gap-2">
              <span className="text-base font-bold">この版に戻しますか？</span>
              <span className="flex-1" />
              <button
                type="button"
                onClick={() => setConfirmRevert(null)}
                aria-label="閉じる"
                className="rounded-full p-2.5 hover:bg-tertiary"
              >
                <X size={18} />
              </button>
            </div>
            <dl className="mt-3 space-y-1 text-sm">
              <div className="flex gap-2">
                <dt className="w-16 shrink-0 text-muted">日時</dt>
                <dd>{formatWikiDateTime(confirmRevert.createdAt)}</dd>
              </div>
              <div className="flex gap-2">
                <dt className="w-16 shrink-0 text-muted">編集者</dt>
                <dd>{confirmRevert.editor?.displayName ?? ""}</dd>
              </div>
              <div className="flex gap-2">
                <dt className="w-16 shrink-0 text-muted">文字数</dt>
                <dd>
                  {confirmRevert.charsAdded > 0
                    ? `+${confirmRevert.charsAdded}`
                    : confirmRevert.charsAdded}
                  文字
                </dd>
              </div>
              {confirmRevert.editSummary && (
                <div className="flex gap-2">
                  <dt className="w-16 shrink-0 text-muted">要約</dt>
                  <dd>{confirmRevert.editSummary}</dd>
                </div>
              )}
            </dl>
            <p className="mt-2 text-xs text-muted">現在の内容は履歴に残ります。</p>
            <div className="mt-4 flex gap-2">
              <button
                type="button"
                onClick={() => setConfirmRevert(null)}
                className="flex-1 rounded-full border border-app px-4 py-2.5 text-sm font-bold hover:bg-tertiary"
              >
                キャンセル
              </button>
              <button
                type="button"
                onClick={() => void revertRevision(confirmRevert.id)}
                disabled={revertingId === confirmRevert.id}
                className="btn-accent flex-1 rounded-full px-4 py-2.5 text-sm font-bold disabled:opacity-50"
              >
                {revertingId === confirmRevert.id ? "戻しています…" : "この版に戻す"}
              </button>
            </div>
          </div>
        </div>
      )}
      </div>
    </div>
  );
}
