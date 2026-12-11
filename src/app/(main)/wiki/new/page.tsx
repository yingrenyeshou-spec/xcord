// Wiki 新規作成。POST /api/wiki。
"use client";
import { useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { BookOpen } from "lucide-react";
import { useMe } from "@/hooks/useSharedData";

const inputCls =
  "w-full rounded-lg border border-app bg-secondary px-3 py-2 text-sm outline-none focus:border-[var(--accent)]";

export default function WikiNewPage() {
  const router = useRouter();
  const { data: me } = useMe();
  const [title, setTitle] = useState("");
  const [slug, setSlug] = useState("");
  const [summary, setSummary] = useState("");
  const [content, setContent] = useState("");
  const [errors, setErrors] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (submitting) return;
    const errs: string[] = [];
    if (!title.trim()) errs.push("タイトルを入力してください");
    if (!content.trim()) errs.push("本文を入力してください");
    if (errs.length > 0) {
      setErrors(errs);
      return;
    }
    setErrors([]);
    setSubmitting(true);
    try {
      const r = await fetch("/api/wiki", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: title.trim(),
          slug: slug.trim() || undefined,
          content,
          summary: summary.trim() || undefined,
        }),
      });
      const data = await r.json().catch(() => null);
      if (!r.ok) {
        setErrors([data?.error || data?.message || `作成できませんでした (${r.status})`]);
        return;
      }
      const createdSlug = data?.slug ?? slug.trim();
      router.push(`/wiki/${encodeURIComponent(createdSlug)}`);
    } catch {
      setErrors(["作成できませんでした"]);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="flex-1 overflow-y-auto">
      <div className="sticky top-0 z-10 bg-primary/80 backdrop-blur border-b border-app px-4 py-3 flex items-center gap-2">
        <BookOpen size={18} />
        <h1 className="font-bold text-lg">記事を作成</h1>
      </div>

      <div className="p-4 sm:p-6 w-full max-w-2xl mx-auto">
        {!me ? (
          <div className="rounded-2xl border border-app bg-secondary p-4">
            <p className="font-bold">ログインが必要です</p>
            <p className="mt-1 text-sm text-secondary">記事を作成するにはログインしてください。</p>
            <Link href="/wiki" className="mt-3 inline-block text-sm font-bold text-accent">
              一覧へ戻る
            </Link>
          </div>
        ) : (
          <form onSubmit={submit} className="space-y-5">
            <div>
              <label className="block text-sm font-bold mb-1">タイトル</label>
              <input
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                maxLength={200}
                placeholder="記事のタイトル"
                className={inputCls}
              />
            </div>

            <div>
              <label className="block text-sm font-bold mb-1">スラッグ（任意）</label>
              <input
                value={slug}
                onChange={(e) => setSlug(e.target.value)}
                maxLength={200}
                placeholder="空欄の場合はタイトルから自動で決まります"
                className={inputCls}
              />
            </div>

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
              <label className="block text-sm font-bold mb-1">本文（Markdown）</label>
              <textarea
                value={content}
                onChange={(e) => setContent(e.target.value)}
                rows={16}
                placeholder="本文を Markdown で書く"
                className={`${inputCls} resize-y font-mono`}
              />
            </div>

            {errors.length > 0 && (
              <ul className="text-sm text-red-400">
                {errors.map((e) => (
                  <li key={e}>{e}</li>
                ))}
              </ul>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="w-full rounded-full bg-accent text-white font-bold py-3 disabled:opacity-50"
            >
              {submitting ? "作成中…" : "作成する"}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
