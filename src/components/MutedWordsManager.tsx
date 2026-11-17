"use client";
// ミュートワードの管理（設定のプライバシータブで使う）。
import { useState } from "react";
import useSWR from "swr";
import { X } from "lucide-react";

const fetcher = (url: string) => fetch(url).then((r) => r.json());

export default function MutedWordsManager() {
  const { data, mutate } = useSWR("/api/me/muted-words", fetcher);
  const [word, setWord] = useState("");
  const [error, setError] = useState("");
  const words: any[] = data?.words || [];

  const add = async () => {
    const w = word.trim();
    if (!w) return;
    setError("");
    const res = await fetch("/api/me/muted-words", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ word: w }),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      setError(data.error || "ミュートワードの追加に失敗しました");
      return; // 入力は残したまま (失敗時に消さない)
    }
    setWord("");
    mutate();
  };

  const remove = async (id: string) => {
    setError("");
    const res = await fetch("/api/me/muted-words", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id }),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      setError(data.error || "ミュートワードの削除に失敗しました");
      return;
    }
    mutate();
  };

  return (
    <div>
      <div className="font-medium">ミュートワード</div>
      <p className="text-sm text-muted mt-1">含まれる投稿をタイムラインに表示しません（大文字・小文字は区別しません）。最大100個まで登録できます。</p>
      <div className="flex gap-2 mt-3">
        <input
          className="input flex-1"
          value={word}
          onChange={(e) => setWord(e.target.value)}
          maxLength={100}
          placeholder="ミュートする単語"
          onKeyDown={(e) => { if (e.key === "Enter") add(); }}
        />
        <button className="btn" onClick={add}>追加</button>
      </div>
      {error && <div className="text-xs text-red-500 mt-2">{error}</div>}
      {words.length > 0 && (
        <div className="flex flex-wrap gap-2 mt-3">
          {words.map((w) => (
            <span key={w.id} className="inline-flex items-center gap-1 px-2 py-1 rounded-full bg-tertiary text-sm">
              {w.word}
              <button onClick={() => remove(w.id)} aria-label={`${w.word} を削除`} className="text-muted hover:text-primary">
                <X size={13} />
              </button>
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
