// Wiki 記事編集。PATCH /api/wiki/[slug]。
"use client";
import { useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import useSWR from "swr";
import { BookOpen, Eye, Pencil, Trash2, X } from "lucide-react";
import { renderAiMarkdown } from "@/lib/aiMarkdown";
import WikiEditor from "../../WikiEditor";
import WikiDiffView from "@/components/wiki/WikiDiffView";
import { mergeThreeWay } from "@/lib/wikiDiff";
import { useMe } from "@/hooks/useSharedData";
import { wikiFetcher, type WikiPageDetail } from "../../wikiTypes";

const inputCls =
  "w-full rounded-lg border border-app bg-secondary px-3 py-2 text-sm outline-none focus:border-[var(--accent)]";

const SUMMARY_MAX = 200;
const CONTENT_MAX = 50000;
const EDIT_SUMMARY_MAX = 200;
const TITLE_MAX = 100;

type LatestPage = { title: string; content: string; summary: string | null; updatedAt: string };

type Tab = "edit" | "preview";

type EditDraft = {
  summary: string;
  content: string;
  editSummary: string;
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

export default function WikiEditPage() {
  const params = useParams();
  const router = useRouter();
  const slug = typeof params?.slug === "string" ? params.slug : "";
  const { data, error } = useSWR<WikiPageDetail>(
    slug ? `/api/wiki/${encodeURIComponent(slug)}` : null,
    wikiFetcher,
    // 編集中に裏で再取得すると競合判定の基準 (baseUpdatedAt) がずれるため止める。
    { revalidateOnFocus: false, revalidateOnReconnect: false },
  );
  const { data: me } = useMe();

  const [title, setTitle] = useState("");
  const [conflict, setConflict] = useState<LatestPage | null>(null);
  const [notice, setNotice] = useState("");
  // 編集を始めた時点の版 (競合検出・3-wayマージの基準)。
  const baseRef = useRef({ updatedAt: "", title: "", content: "", summary: "" });
  const [summary, setSummary] = useState("");
  const [content, setContent] = useState("");
  const [editSummary, setEditSummary] = useState("");
  const [isProtected, setIsProtected] = useState(false);
  const [tab, setTab] = useState<Tab>("edit");
  const [initialized, setInitialized] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [draftSavedAt, setDraftSavedAt] = useState<string | null>(null);
  const [pendingDraft, setPendingDraft] = useState<EditDraft | null>(null);
  const initialRef = useRef({ summary: "", content: "", editSummary: "" });
  const dirtyRef = useRef(false);

  const draftKey = `wiki:edit-draft:${slug}`;

  useEffect(() => {
    if (data && !initialized) {
      const s = data.summary ?? "";
      setSummary(s);
      setContent(data.content);
      setIsProtected(data.isProtected ?? false);
      initialRef.current = { summary: s, content: data.content, editSummary: "" };
      baseRef.current = { updatedAt: data.updatedAt, title: data.title, content: data.content, summary: s };
      setTitle(data.title);
      setInitialized(true);
    }
  }, [data, initialized]);

  // 下書きの読み込み（復元するかはバナーで確認する）。
  useEffect(() => {
    if (!slug) return;
    try {
      const raw = localStorage.getItem(draftKey);
      if (!raw) return;
      const d = JSON.parse(raw) as EditDraft;
      if (d.summary || d.content || d.editSummary) setPendingDraft(d);
    } catch {
      // 壊れた下書きは無視する。
    }
  }, [slug, draftKey]);

  // 入力から 500ms 後に localStorage へ自動保存する。
  useEffect(() => {
    if (!me || !initialized) return;
    const init = initialRef.current;
    const dirty =
      summary !== init.summary || content !== init.content || editSummary !== init.editSummary;
    dirtyRef.current = dirty;
    if (!dirty) return;
    const t = setTimeout(() => {
      try {
        localStorage.setItem(
          draftKey,
          JSON.stringify({ summary, content, editSummary, savedAt: Date.now() }),
        );
        setDraftSavedAt(
          new Date().toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit" }),
        );
      } catch {
        // 保存できない環境では黙って諦める。
      }
    }, 500);
    return () => clearTimeout(t);
  }, [summary, content, editSummary, me, initialized, draftKey]);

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
    setSummary(pendingDraft.summary ?? "");
    setContent(pendingDraft.content ?? "");
    setEditSummary(pendingDraft.editSummary ?? "");
    setPendingDraft(null);
  }

  function discardDraft() {
    try {
      localStorage.removeItem(draftKey);
    } catch {
      // 無視する。
    }
    setPendingDraft(null);
  }

  function clearDraft() {
    try {
      localStorage.removeItem(draftKey);
    } catch {
      // 無視する。
    }
  }

  /** 保存時に他の人の更新が見つかった: 重ならなければ自動マージ、重なれば選択を促す。 */
  function handleConflict(latest: LatestPage) {
    const base = baseRef.current;
    const merged = mergeThreeWay(base.content, content, latest.content);
    if (merged.ok) {
      setContent(merged.text);
      baseRef.current = {
        updatedAt: latest.updatedAt,
        title: latest.title,
        content: latest.content,
        summary: latest.summary ?? "",
      };
      setConflict(null);
      setNotice("他の人の更新を自動で取り込みました。内容を確認して、もう一度保存してください。");
    } else {
      setConflict(latest);
      setNotice("");
      setErrors(["他の人が同じ箇所を更新していたため、自動でまとめられませんでした。"]);
    }
  }

  function takeLatest() {
    if (!conflict) return;
    setContent(conflict.content);
    setSummary(conflict.summary ?? "");
    setTitle(conflict.title);
    baseRef.current = {
      updatedAt: conflict.updatedAt,
      title: conflict.title,
      content: conflict.content,
      summary: conflict.summary ?? "",
    };
    setConflict(null);
    setErrors([]);
    setNotice("最新版を読み込みました。");
  }

  function keepMine() {
    if (!conflict) return;
    baseRef.current = {
      updatedAt: conflict.updatedAt,
      title: conflict.title,
      content: conflict.content,
      summary: conflict.summary ?? "",
    };
    setConflict(null);
    setErrors([]);
    setNotice("最新版を基準にしました。保存すると自分の内容で上書きされます。");
  }

  // Ctrl/Cmd+S で保存。
  const submitRef = useRef<() => void>(() => {});
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        submitRef.current();
      }
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, []);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (submitting) return;
    setNotice("");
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
          ...(title.trim() && title.trim() !== baseRef.current.title ? { title: title.trim() } : {}),
          baseUpdatedAt: baseRef.current.updatedAt,
          ...(data?.canProtect ? { isProtected } : {}),
        }),
      });
      const res = await r.json().catch(() => null);
      if (r.status === 409 && res?.latest && typeof res.latest.content === "string") {
        handleConflict(res.latest as LatestPage);
        return;
      }
      if (!r.ok) {
        setErrors([res?.error || res?.message || `保存できませんでした (${r.status})`]);
        return;
      }
      clearDraft();
      dirtyRef.current = false;
      router.push(`/wiki/${encodeURIComponent(slug)}`);
    } catch {
      setErrors(["保存できませんでした"]);
    } finally {
      setSubmitting(false);
    }
  }

  async function publish() {
    if (publishing || !data) return;
    setErrors([]);
    setPublishing(true);
    try {
      const r = await fetch(`/api/wiki/${encodeURIComponent(slug)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          status: "published",
          baseUpdatedAt: baseRef.current.updatedAt,
          ...(data.canProtect ? { isProtected } : {}),
        }),
      });
      const res = await r.json().catch(() => null);
      if (!r.ok) {
        setErrors([res?.error || res?.message || `公開できませんでした (${r.status})`]);
        return;
      }
      router.push(`/wiki/${encodeURIComponent(slug)}?published=1`);
    } catch {
      setErrors(["公開できませんでした"]);
    } finally {
      setPublishing(false);
    }
  }

  async function removePage() {
    if (deleting) return;
    setErrors([]);
    setDeleting(true);
    try {
      const r = await fetch(`/api/wiki/${encodeURIComponent(slug)}`, { method: "DELETE" });
      const res = await r.json().catch(() => null);
      if (!r.ok) {
        setErrors([res?.error || res?.message || `削除できませんでした (${r.status})`]);
        return;
      }
      clearDraft();
      dirtyRef.current = false;
      router.push("/wiki");
    } catch {
      setErrors(["削除できませんでした"]);
    } finally {
      setDeleting(false);
      setShowDeleteConfirm(false);
    }
  }

  submitRef.current = () => {
    if (!submitting && initialized && me) void submit({ preventDefault() {} } as FormEvent);
  };

  const canDelete = Boolean(data && me && (me.id === data.author.id || data.canProtect));

  return (
    <div className="flex-1 min-h-0 overflow-y-auto">
      <div className="sticky top-0 z-10 bg-primary/80 backdrop-blur border-b border-app px-4 py-3 flex items-center gap-2">
        <BookOpen size={18} />
        <h1 className="font-bold text-lg">記事を編集</h1>
      </div>

      <div className="p-4 sm:p-6 w-full max-w-5xl mx-auto">
        {!me ? (
          <div className="rounded-2xl border border-app bg-secondary p-4">
            <p className="font-bold">ログインが必要です</p>
            <p className="mt-1 text-sm text-secondary">記事を編集するにはログインしてください。</p>
            <div className="mt-3 flex gap-4">
              <Link href="/login" className="text-sm font-bold text-accent">
                ログインする
              </Link>
              <Link href="/wiki" className="text-sm font-bold text-accent">
                一覧へ戻る
              </Link>
            </div>
          </div>
        ) : error ? (
          <p className="text-sm text-muted">読み込みに失敗しました</p>
        ) : !data || !initialized ? (
          <p className="text-sm text-muted">読み込み中…</p>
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
              <label htmlFor="wiki-edit-title" className="block text-sm font-bold mb-1">タイトル</label>
              <input
                id="wiki-edit-title"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                maxLength={TITLE_MAX}
                className={inputCls}
              />
              <p className="mt-1 text-xs text-muted">URL (slug) は変わりません。</p>
            </div>
            {notice && (
              <p role="status" className="rounded-xl border border-app bg-secondary px-4 py-2.5 text-sm font-bold">
                {notice}
              </p>
            )}
            {conflict && (
              <div className="rounded-xl border border-app bg-secondary px-4 py-3" role="alert">
                <p className="text-sm font-bold">編集が競合しています</p>
                <p className="mt-0.5 text-xs text-muted">
                  下は「最新版 → あなたの内容」の差分です。どちらを残すか選んでください。
                </p>
                <div className="mt-2 max-h-72 overflow-y-auto rounded-lg border border-app bg-primary py-1">
                  <WikiDiffView oldText={conflict.content} newText={content} />
                </div>
                <div className="mt-3 flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={keepMine}
                    className="rounded-full border border-app px-4 py-2.5 text-sm font-bold hover:bg-tertiary"
                  >
                    自分の内容で上書きする
                  </button>
                  <button
                    type="button"
                    onClick={takeLatest}
                    className="rounded-full border border-app px-4 py-2.5 text-sm font-bold hover:bg-tertiary"
                  >
                    最新版を読み込む (自分の編集は破棄)
                  </button>
                </div>
              </div>
            )}
            {data.status === "draft" && (
              <p className="text-xs text-muted">
                この記事はまだ下書きです。「公開する」を押すとみんなが見られるようになります。
              </p>
            )}

            <div>
              <label htmlFor="wiki-edit-summary" className="block text-sm font-bold mb-1">概要</label>
              <textarea
                id="wiki-edit-summary"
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
                <span className="text-sm font-bold">本文</span>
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
                <WikiEditor value={content} onChange={setContent} maxLength={CONTENT_MAX} />
              ) : (
                <div className="flow-root min-h-[300px] rounded-lg border border-app bg-secondary px-3 py-2 text-sm leading-relaxed break-words">
                  {content.trim() ? (
                    renderAiMarkdown(content)
                  ) : (
                    <span className="text-muted">プレビューする内容がありません</span>
                  )}
                </div>
              )}
              <CharCounter value={content.length} max={CONTENT_MAX} />
            </div>

            <div>
              <label htmlFor="wiki-edit-esummary" className="block text-sm font-bold mb-1">編集要約</label>
              <input
                id="wiki-edit-esummary"
                value={editSummary}
                onChange={(e) => setEditSummary(e.target.value)}
                maxLength={EDIT_SUMMARY_MAX}
                placeholder="何を変更したか（任意）"
                className={inputCls}
              />
              <CharCounter value={editSummary.length} max={EDIT_SUMMARY_MAX} />
            </div>

            {draftSavedAt && (
              <p className="text-xs text-muted">下書きを保存しました {draftSavedAt}</p>
            )}

            {data.canProtect && (
              <label className="flex items-start gap-2 rounded-xl border border-app bg-secondary px-4 py-3 text-sm">
                <input
                  type="checkbox"
                  checked={isProtected}
                  onChange={(e) => setIsProtected(e.target.checked)}
                  className="mt-0.5 h-5 w-5 shrink-0 accent-[var(--accent-btn)]"
                />
                <span>
                  <span className="font-bold">この記事を保護する</span>
                  <span className="block text-xs text-muted">
                    保護中は管理者だけが編集できます。荒らしから記事を守るときに使います。
                  </span>
                </span>
              </label>
            )}

            {errors.length > 0 && (
              <ul className="text-sm text-error">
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
                className="btn-accent flex-1 rounded-full font-bold py-3 disabled:opacity-50"
              >
                {submitting ? "保存中…" : "保存する (Ctrl+S)"}
              </button>
            </div>

            {data.status === "draft" && (
              <button
                type="button"
                onClick={() => void publish()}
                disabled={publishing}
                className="btn-accent w-full rounded-full font-bold py-3 disabled:opacity-50"
              >
                {publishing ? "公開中…" : "公開する"}
              </button>
            )}

            {canDelete && (
              <button
                type="button"
                onClick={() => setShowDeleteConfirm(true)}
                className="inline-flex items-center gap-1 rounded-full border border-app px-4 py-2.5 text-sm font-bold text-error hover:bg-tertiary"
              >
                <Trash2 size={14} />
                削除する
              </button>
            )}
          </form>
        )}
      </div>

      {showDeleteConfirm && data && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-md rounded-2xl bg-primary border border-app p-4">
            <div className="flex items-center gap-2">
              <span className="text-base font-bold">記事を削除しますか？</span>
              <span className="flex-1" />
              <button
                type="button"
                onClick={() => setShowDeleteConfirm(false)}
                aria-label="閉じる"
                className="rounded-full p-2.5 hover:bg-tertiary"
              >
                <X size={18} />
              </button>
            </div>
            <p className="mt-2 text-sm text-secondary">
              「{data.title}」を削除すると一覧から見えなくなります。履歴は残ります。
            </p>
            <div className="mt-4 flex gap-2">
              <button
                type="button"
                onClick={() => setShowDeleteConfirm(false)}
                className="flex-1 rounded-full border border-app px-4 py-2.5 text-sm font-bold hover:bg-tertiary"
              >
                キャンセル
              </button>
              <button
                type="button"
                onClick={() => void removePage()}
                disabled={deleting}
                className="flex-1 rounded-full bg-red-600 text-white px-4 py-2.5 text-sm font-bold disabled:opacity-50"
              >
                {deleting ? "削除中…" : "削除する"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
