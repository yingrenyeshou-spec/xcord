// Wiki 新規作成。POST /api/wiki。
"use client";
import { Suspense, useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { BookOpen, Eye, Pencil } from "lucide-react";
import { useMe } from "@/hooks/useSharedData";
import { renderAiMarkdown } from "@/lib/aiMarkdown";

const inputCls =
  "w-full rounded-lg border border-app bg-secondary px-3 py-2 text-sm outline-none focus:border-[var(--accent)]";

const TITLE_MAX = 100;
const SUMMARY_MAX = 200;
const CONTENT_MAX = 50000;
const DRAFT_KEY = "wiki:new-draft";

type NewDraft = {
  title: string;
  slug: string;
  summary: string;
  content: string;
  savedAt: number;
};

function CharCounter({ value, max }: { value: number; max: number }) {
  const remain = max - value;
  return (
    <p className={`mt-1 text-right text-xs ${remain <= 10 ? "text-warn" : "text-muted"}`}>
      {value} / {max}文字
    </p>
  );
}

function MarkdownHelp() {
  return (
    <p className="text-xs text-muted">
      見出し・太字・リンク・表・画像・タスクリスト・脚注に対応しています（例：# 見出し、**太字**、[文字](URL)、![説明](画像URL)）。
    </p>
  );
}

type Tab = "edit" | "preview";

function WikiNewPageInner() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { data: me } = useMe();
  const [title, setTitle] = useState(() => searchParams.get("title") ?? "");
  const [slug, setSlug] = useState("");
  const [summary, setSummary] = useState("");
  const [content, setContent] = useState("");
  const [tab, setTab] = useState<Tab>("edit");
  const [errors, setErrors] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [draftSavedAt, setDraftSavedAt] = useState<string | null>(null);
  const [pendingDraft, setPendingDraft] = useState<NewDraft | null>(null);
  const dirtyRef = useRef(false);

  // 下書きの読み込み（復元するかはバナーで確認する）。
  useEffect(() => {
    try {
      const raw = localStorage.getItem(DRAFT_KEY);
      if (!raw) return;
      const d = JSON.parse(raw) as NewDraft;
      if (d.title || d.slug || d.summary || d.content) setPendingDraft(d);
    } catch {
      // 壊れた下書きは無視する。
    }
  }, []);

  // 入力から 500ms 後に localStorage へ自動保存する。
  useEffect(() => {
    if (!me) return;
    const dirty = Boolean(title || slug || summary || content);
    dirtyRef.current = dirty;
    if (!dirty) return;
    const t = setTimeout(() => {
      try {
        localStorage.setItem(
          DRAFT_KEY,
          JSON.stringify({ title, slug, summary, content, savedAt: Date.now() }),
        );
        setDraftSavedAt(
          new Date().toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit" }),
        );
      } catch {
        // 保存できない環境では黙って諦める。
      }
    }, 500);
    return () => clearTimeout(t);
  }, [title, slug, summary, content, me]);

  // 未保存の変更がある場合のみ離脱警告を出す。
  useEffect(() => {
    const handler = (e: BeforeUnloadEvent) => {
      if (dirtyRef.current) e.preventDefault();
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, []);

  function restoreDraft() {
    if (!pendingDraft) return;
    setTitle(pendingDraft.title ?? "");
    setSlug(pendingDraft.slug ?? "");
    setSummary(pendingDraft.summary ?? "");
    setContent(pendingDraft.content ?? "");
    setPendingDraft(null);
  }

  function discardDraft() {
    try {
      localStorage.removeItem(DRAFT_KEY);
    } catch {
      // 無視する。
    }
    setPendingDraft(null);
  }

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
      try {
        localStorage.removeItem(DRAFT_KEY);
      } catch {
        // 無視する。
      }
      dirtyRef.current = false;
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
            <div className="mt-3 flex gap-4">
              <Link href="/login" className="text-sm font-bold text-accent">
                ログインする
              </Link>
              <Link href="/wiki" className="text-sm font-bold text-accent">
                一覧へ戻る
              </Link>
            </div>
          </div>
        ) : (
          <form onSubmit={submit} className="space-y-5">
            {pendingDraft && (
              <div className="rounded-xl border border-app bg-secondary px-4 py-3">
                <p className="text-sm font-bold">保存された下書きがあります</p>
                <p className="mt-0.5 text-xs text-muted">
                  {pendingDraft.savedAt
                    ? `${new Date(pendingDraft.savedAt).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo" })} に保存された内容があります。`
                    : "前回入力した内容があります。"}
                </p>
                <div className="mt-2 flex gap-2">
                  <button
                    type="button"
                    onClick={restoreDraft}
                    className="rounded-full border border-app px-4 py-2.5 text-sm font-bold hover:bg-tertiary"
                  >
                    復元する
                  </button>
                  <button
                    type="button"
                    onClick={discardDraft}
                    className="rounded-full border border-app px-4 py-2.5 text-sm font-bold hover:bg-tertiary"
                  >
                    破棄する
                  </button>
                </div>
              </div>
            )}

            <div>
              <label className="block text-sm font-bold mb-1">タイトル</label>
              <input
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                maxLength={TITLE_MAX}
                placeholder="記事のタイトル"
                className={inputCls}
              />
              <CharCounter value={title.length} max={TITLE_MAX} />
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
                maxLength={SUMMARY_MAX}
                rows={2}
                placeholder="記事の概要"
                className={`${inputCls} resize-y`}
              />
              <CharCounter value={summary.length} max={SUMMARY_MAX} />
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
                    className={`px-4 py-2.5 ${tab === "edit" ? "bg-[var(--accent-btn)] text-white" : ""}`}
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
                    className={`px-4 py-2.5 ${tab === "preview" ? "bg-[var(--accent-btn)] text-white" : ""}`}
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
                  maxLength={CONTENT_MAX}
                  rows={16}
                  placeholder="本文を Markdown で書く"
                  className={`${inputCls} resize-y font-mono`}
                />
              ) : (
                <div className="min-h-[300px] rounded-lg border border-app bg-secondary px-3 py-2 text-sm leading-relaxed break-words">
                  {content.trim() ? (
                    renderAiMarkdown(content)
                  ) : (
                    <span className="text-muted">プレビューする内容がありません</span>
                  )}
                </div>
              )}
              <CharCounter value={content.length} max={CONTENT_MAX} />
              <MarkdownHelp />
            </div>

            {draftSavedAt && (
              <p className="text-xs text-muted">下書きを保存しました {draftSavedAt}</p>
            )}

            {errors.length > 0 && (
              <ul className="text-sm text-error">
                {errors.map((e) => (
                  <li key={e}>{e}</li>
                ))}
              </ul>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="btn-accent w-full rounded-full font-bold py-3 disabled:opacity-50"
            >
              {submitting ? "作成中…" : "作成する"}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}

export default function WikiNewPage() {
  return (
    <Suspense fallback={<p className="p-4 text-sm text-muted">読み込み中…</p>}>
      <WikiNewPageInner />
    </Suspense>
  );
}
