"use client";

// Wiki AI下書きボタン (Team C)。
// 話題入力欄 + 「AIで下書きを作る」ボタン。POST /api/wiki/ai-draft を呼び、
// 成功したら /wiki/[slug]/edit へ遷移する (下書きの確認・公開は編集画面で)。
// 失敗時は画面内にエラーを出す。どこにもマウントしないこと
// (親が統合時に Wiki 一覧へマウントする)。

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Sparkles } from "lucide-react";

export default function WikiAiDraftButton() {
  const router = useRouter();
  const [topic, setTopic] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const createDraft = async () => {
    if (loading) return;
    setLoading(true);
    setError("");
    try {
      const r = await fetch("/api/wiki/ai-draft", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ topic: topic.trim() }),
      });
      const data = await r.json().catch(() => ({}));
      if (!r.ok || !data?.slug) {
        setError(data?.error || `下書きを作れませんでした (${r.status})`);
        return;
      }
      router.push(`/wiki/${encodeURIComponent(data.slug)}/edit`);
    } catch {
      setError("通信に失敗しました。しばらくしてからもう一度お試しください");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="space-y-2">
      <label htmlFor="wiki-ai-draft-topic" className="block text-sm font-bold">
        話題
      </label>
      <div className="flex items-center gap-2">
        <input
          id="wiki-ai-draft-topic"
          className="input flex-1 min-w-0 !py-2.5"
          placeholder="話題を入力（空欄でトレンドから選ぶ）"
          value={topic}
          maxLength={100}
          disabled={loading}
          onChange={(e) => setTopic(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") void createDraft();
          }}
        />
        <button
          type="button"
          onClick={() => void createDraft()}
          disabled={loading}
          className="btn-accent shrink-0 inline-flex items-center gap-1.5 rounded-full px-4 py-2.5 text-sm font-bold disabled:opacity-50 hover:opacity-90 transition-opacity"
        >
          <Sparkles size={15} />
          {loading ? "作成中…" : "AIで下書きを作る"}
        </button>
      </div>
      {loading && (
        <p className="text-sm text-muted">AIが下書きを作成しています（数十秒かかる場合があります）</p>
      )}
      {error && <p className="text-sm text-error">{error}</p>}
    </div>
  );
}
