"use client";
import { useEffect, useRef, useState } from "react";
import { Languages, Sparkles, Loader2 } from "lucide-react";
import { isLikelyForeignPost } from "@/lib/lang";

// ツイート詳細/フィードカードの本文下に置く、AI要約 + 自動翻訳のミニツールバー。
// - 翻訳: 「外国語っぽい投稿」だけを対象に、表示領域に入ったタイミングで自動翻訳する
//         (日本語の投稿には翻訳UI自体を出さない)
// - AI要約: enableSummary=true のとき(=投稿を開いた詳細画面)だけボタンを表示する。
//           フィード一覧(ホームなど)では表示しない。
export default function PostAiTools({
  postId,
  content,
  enableSummary = false,
}: {
  postId: string;
  content: string;
  enableSummary?: boolean;
}) {
  const isForeign = isLikelyForeignPost(content);

  const [translation, setTranslation] = useState<string | null>(null);
  const [showOriginal, setShowOriginal] = useState(false);
  const [translating, setTranslating] = useState(false);
  const [translateError, setTranslateError] = useState("");
  const [triggered, setTriggered] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);

  const [summary, setSummary] = useState<string | null>(null);
  const [showSummary, setShowSummary] = useState(false);
  const [summarizing, setSummarizing] = useState(false);
  const [summaryError, setSummaryError] = useState("");

  // 外国語の投稿が画面内に入ったら自動で翻訳を取得する(フィード内の全投稿を
  // 一斉に翻訳しないよう、表示領域に入った投稿だけ順次リクエストする)
  useEffect(() => {
    if (!isForeign || triggered) return;
    const el = rootRef.current;
    if (!el) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0].isIntersecting) {
          setTriggered(true);
          observer.disconnect();
        }
      },
      { rootMargin: "200px" }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [isForeign, triggered]);

  useEffect(() => {
    if (!triggered || translation || translating) return;
    let cancelled = false;
    (async () => {
      setTranslating(true);
      setTranslateError("");
      try {
        // 2026-12-08 連続スイープ 0141 #3: 翻訳の実行は POST (GET は
        // キャッシュ専用。GET での Gemini 呼び出しは他サイトからの遷移で
        // 翻訳枠を消費されるため)。
        const res = await fetch(`/api/posts/${postId}/translate?lang=ja`, { method: "POST" });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "翻訳に失敗しました");
        if (!cancelled) setTranslation(data.translation);
      } catch (err) {
        if (!cancelled) setTranslateError(err instanceof Error ? err.message : "翻訳に失敗しました");
      } finally {
        if (!cancelled) setTranslating(false);
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [triggered]);

  const handleSummary = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (summary) {
      setShowSummary((v) => !v);
      return;
    }
    setSummarizing(true);
    setSummaryError("");
    try {
      const res = await fetch(`/api/posts/${postId}/ai-summary`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "AI要約に失敗しました");
      setSummary(data.summary);
      setShowSummary(true);
    } catch (err) {
      setSummaryError(err instanceof Error ? err.message : "AI要約に失敗しました");
    } finally {
      setSummarizing(false);
    }
  };

  if (!content?.trim()) return null;
  if (!isForeign && !enableSummary) return null;

  return (
    <div ref={rootRef} data-no-thread-link>
      {/* AI要約は本文の邪魔にならないよう、ツイートカード右上の丸バッジに集約する。
          (親の .post-shell / article は relative なので、ここはその右上隅に張り付く) */}
      {enableSummary && (
        <button
          type="button"
          onClick={handleSummary}
          disabled={summarizing}
          title={summary ? (showSummary ? "AI要約を隠す" : "AI要約を表示") : "AI要約"}
          aria-label="AI要約"
          className={`absolute top-3 right-3 z-10 inline-flex items-center justify-center w-8 h-8 rounded-full border transition-colors ${
            showSummary && summary
              ? "bg-[var(--accent)]/15 border-[var(--accent)]/40 text-[var(--accent)]"
              : "bg-tertiary/60 border-app text-muted hover:text-[var(--accent)] hover:bg-tertiary"
          }`}
        >
          {summarizing ? <Loader2 size={14} className="animate-spin" /> : <Sparkles size={14} />}
        </button>
      )}

      {isForeign && (translating || translateError || translation) && (
        <div className="mt-1.5 flex items-center gap-3 text-xs" onClick={(e) => e.stopPropagation()}>
          {(translating || translateError) && (
            <span className="inline-flex items-center gap-1 text-muted">
              {translating ? <Loader2 size={12} className="animate-spin" /> : <Languages size={12} />}
              {translating ? "翻訳中…" : "翻訳できませんでした"}
            </span>
          )}
          {translation && (
            <button
              onClick={(e) => {
                e.stopPropagation();
                setShowOriginal((v) => !v);
              }}
              className="inline-flex items-center gap-1 text-muted hover:text-[var(--accent)] transition-colors"
            >
              <Languages size={12} />
              {showOriginal ? "翻訳を表示" : "原文を表示"}
            </button>
          )}
        </div>
      )}

      {isForeign && translation && !showOriginal && (
        <div className="mt-1.5 rounded-lg bg-tertiary/40 border border-app px-3 py-2 text-sm" onClick={(e) => e.stopPropagation()}>
          <div className="text-[11px] text-muted mb-1 inline-flex items-center gap-1"><Languages size={11} /> 翻訳</div>
          {translation}
        </div>
      )}

      {summaryError && <div className="mt-1 text-xs text-red-400" onClick={(e) => e.stopPropagation()}>{summaryError}</div>}
      {showSummary && summary && (
        <div className="mt-1.5 rounded-lg bg-tertiary/40 border border-app px-3 py-2 text-sm" onClick={(e) => e.stopPropagation()}>
          <div className="text-[11px] text-muted mb-1 inline-flex items-center gap-1"><Sparkles size={11} /> 要約</div>
          {summary}
        </div>
      )}
    </div>
  );
}
