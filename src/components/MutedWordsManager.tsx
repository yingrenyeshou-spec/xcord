"use client";
// ミュートワードの管理（設定のプライバシータブで使う）。
import { useState } from "react";
import useSWR from "swr";
import { X } from "lucide-react";

const fetcher = (url: string) => fetch(url).then((r) => r.json());

export default function MutedWordsManager() {
  const { data, mutate } = useSWR("/api/me/muted-words", fetcher);
  const [word, setWord] = useState("");
  const words: any[] = data?.words || [];

  const add = async () => {
    const w = word.trim();
    if (!w) return;
    setWord("");
    await fetch("/api/me/muted-words", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ word: w }),
    });
    mutate();
  };

  const remove = async (id: string) => {
    await fetch("/api/me/muted-words", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id }),
    });
    mutate();
  };

  return (
    <div>
      <div className="font-medium">ミュートワード</div>
      <p className="text-sm text-muted mt-1">含まれる投稿をタイムラインに表示しません（大文字・小文字は区別しません）。</p>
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
