"use client";
import { useState } from "react";
import { Languages, Sparkles, Loader2 } from "lucide-react";

// ツイート詳細/フィードカードの本文下に置く、AI要約 + 自動翻訳のミニツールバー。
// - 「翻訳」: 原文とAI翻訳(Gemini)をその場でトグル表示
// - 「AI要約」: 本文・返信数・添付有無をまとめてGeminiに要約させ、その場に表示
export default function PostAiTools({ postId, content }: { postId: string; content: string }) {
  const [translation, setTranslation] = useState<string | null>(null);
  const [showTranslation, setShowTranslation] = useState(false);
  const [translating, setTranslating] = useState(false);
  const [translateError, setTranslateError] = useState("");

  const [summary, setSummary] = useState<string | null>(null);
  const [showSummary, setShowSummary] = useState(false);
  const [summarizing, setSummarizing] = useState(false);
  const [summaryError, setSummaryError] = useState("");

  if (!content?.trim()) return null;

  const handleTranslate = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (translation) {
      setShowTranslation((v) => !v);
      return;
    }
    setTranslating(true);
    setTranslateError("");
    try {
      const res = await fetch(`/api/posts/${postId}/translate?lang=ja`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "翻訳に失敗しました");
      setTranslation(data.translation);
      setShowTranslation(true);
    } catch (err) {
      setTranslateError(err instanceof Error ? err.message : "翻訳に失敗しました");
    } finally {
      setTranslating(false);
    }
  };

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

  return (
    <div data-no-thread-link onClick={(e) => e.stopPropagation()}>
      <div className="mt-1.5 flex items-center gap-3 text-xs">
        <button
          onClick={handleTranslate}
          disabled={translating}
          className="inline-flex items-center gap-1 text-muted hover:text-[var(--accent)] transition-colors"
        >
          {translating ? <Loader2 size={12} className="animate-spin" /> : <Languages size={12} />}
          {translation ? (showTranslation ? "原文を表示" : "翻訳を表示") : "翻訳"}
        </button>
        <button
          onClick={handleSummary}
          disabled={summarizing}
          className="inline-flex items-center gap-1 text-muted hover:text-[var(--accent)] transition-colors"
        >
          {summarizing ? <Loader2 size={12} className="animate-spin" /> : <Sparkles size={12} />}
          {summary ? (showSummary ? "要約を隠す" : "AI要約を表示") : "AI要約"}
        </button>
      </div>

      {translateError && <div className="mt-1 text-xs text-red-400">{translateError}</div>}
      {showTranslation && translation && (
        <div className="mt-1.5 rounded-lg bg-tertiary/40 border border-app px-3 py-2 text-sm">
          <div className="text-[11px] text-muted mb-1 inline-flex items-center gap-1"><Languages size={11} /> AI翻訳(Gemini)</div>
          {translation}
        </div>
      )}

      {summaryError && <div className="mt-1 text-xs text-red-400">{summaryError}</div>}
      {showSummary && summary && (
        <div className="mt-1.5 rounded-lg bg-tertiary/40 border border-app px-3 py-2 text-sm">
          <div className="text-[11px] text-muted mb-1 inline-flex items-center gap-1"><Sparkles size={11} /> AI要約(Gemini)</div>
          {summary}
        </div>
      )}
    </div>
  );
}
