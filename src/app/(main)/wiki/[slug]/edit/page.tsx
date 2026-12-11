// Wiki 記事編集。PATCH /api/wiki/[slug]。
"use client";
import { useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import useSWR from "swr";
import { BookOpen, Eye, Pencil } from "lucide-react";
import { renderAiMarkdown } from "@/lib/aiMarkdown";
import { wikiFetcher, type WikiPageDetail } from "../../wikiTypes";

const inputCls =
  "w-full rounded-lg border border-app bg-secondary px-3 py-2 text-sm outline-none focus:border-[var(--accent)]";

type Tab = "edit" | "preview";

export default function WikiEditPage() {
  const params = useParams();
  const router = useRouter();
  const slug = typeof params?.slug === "string" ? params.slug : "";
  const { data, error } = useSWR<WikiPageDetail>(
    slug ? `/api/wiki/${encodeURIComponent(slug)}` : null,
    wikiFetcher,
  );

  const [summary, setSummary] = useState("");
  const [content, setContent] = useState("");
  const [editSummary, setEditSummary] = useState("");
  const [tab, setTab] = useState<Tab>("edit");
  const [initialized, setInitialized] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (data && !initialized) {
      setSummary(data.summary ?? "");
      setContent(data.content);
      setInitialized(true);
    }
  }, [data, initialized]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (submitting) return;
    if (!content.trim()) {
      setErrors(["本文を入力してください"]);
      return;
    }
    setErrors([]);
    setSubmitting(true);
    try {
      const r = await fetch(`/api/wiki/${encodeURIComponent(slug)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          content,
          summary: summary.trim() || undefined,
          editSummary: editSummary.trim() || undefined,
        }),
      });
      const res = await r.json().catch(() => null);
      if (!r.ok) {
        setErrors([res?.error || res?.message || `保存できませんでした (${r.status})`]);
        return;
      }
      router.push(`/wiki/${encodeURIComponent(slug)}`);
    } catch {
      setErrors(["保存できませんでした"]);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="flex-1 overflow-y-auto">
      <div className="sticky top-0 z-10 bg-primary/80 backdrop-blur border-b border-app px-4 py-3 flex items-center gap-2">
        <BookOpen size={18} />
        <h1 className="font-bold text-lg">記事を編集</h1>
      </div>

      <div className="p-4 sm:p-6 w-full max-w-2xl mx-auto">
        {error ? (
          <p className="text-sm text-muted">読み込みに失敗しました</p>
        ) : !data || !initialized ? (
          <p className="text-sm text-muted">読み込み中…</p>
        ) : (
          <form onSubmit={submit} className="space-y-5">
            <p className="text-sm font-bold">{data.title}</p>

            <div>
              <label className="block text-sm font-bold mb-1">概要</label>
              <textarea
                value={summary}
                onChange={(e) => setSummary(e.target.value)}
                maxLength={500}
                rows={2}
                placeholder="記事の概要"
                className={`${inputCls} resize-y`}
              />
            </div>

            <div>
              <div className="mb-1 flex items-center gap-2">
                <span className="text-sm font-bold">本文（Markdown）</span>
                <span className="flex-1" />
                <div className="flex rounded-full border border-app overflow-hidden text-xs font-bold">
                  <button
                    type="button"
                    onClick={() => setTab("edit")}
                    aria-pressed={tab === "edit"}
                    className={`px-3 py-1 ${tab === "edit" ? "bg-accent text-white" : ""}`}
                  >
                    <span className="inline-flex items-center gap-1">
                      <Pencil size={12} />
                      編集
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setTab("preview")}
                    aria-pressed={tab === "preview"}
                    className={`px-3 py-1 ${tab === "preview" ? "bg-accent text-white" : ""}`}
                  >
                    <span className="inline-flex items-center gap-1">
                      <Eye size={12} />
                      プレビュー
                    </span>
                  </button>
                </div>
              </div>
              {tab === "edit" ? (
                <textarea
                  value={content}
                  onChange={(e) => setContent(e.target.value)}
                  rows={16}
                  placeholder="本文を Markdown で書く"
                  className={`${inputCls} resize-y font-mono`}
                />
              ) : (
                <div className="min-h-[300px] rounded-lg border border-app bg-secondary px-3 py-2 text-sm leading-relaxed break-words">
                  {content.trim() ? renderAiMarkdown(content) : <span className="text-muted">プレビューする内容がありません</span>}
                </div>
              )}
            </div>

            <div>
              <label className="block text-sm font-bold mb-1">編集要約</label>
              <input
                value={editSummary}
                onChange={(e) => setEditSummary(e.target.value)}
                maxLength={200}
                placeholder="何を変更したか（任意）"
                className={inputCls}
              />
            </div>

            {errors.length > 0 && (
              <ul className="text-sm text-red-400">
                {errors.map((e) => (
                  <li key={e}>{e}</li>
                ))}
              </ul>
            )}

            <div className="flex gap-2">
              <Link
                href={`/wiki/${encodeURIComponent(slug)}`}
                className="rounded-full border border-app px-4 py-3 text-sm font-bold hover:bg-tertiary"
              >
                キャンセル
              </Link>
              <button
                type="submit"
                disabled={submitting}
                className="flex-1 rounded-full bg-accent text-white font-bold py-3 disabled:opacity-50"
              >
                {submitting ? "保存中…" : "保存する"}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
