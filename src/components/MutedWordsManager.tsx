"use client";
// ミュートワードの管理（設定のプライバシータブで使う）。
import { useState } from "react";
import useSWR from "swr";
import { X } from "lucide-react";

// 2026-11-23 設定班 0741 #16: !r.ok 時に throw する strict fetcher。
// 従来は 401/500 時に {error} を返して words が空配列扱いになり、
// エラー表示なしにミュートワード0件と誤表示されていた。
const fetcher = async (url: string) => {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`読み込みに失敗しました (${r.status})`);
  return r.json();
};

export default function MutedWordsManager() {
  const { data, error: loadError, mutate } = useSWR("/api/me/muted-words", fetcher, { shouldRetryOnError: false });
  const [word, setWord] = useState("");
  const [error, setError] = useState("");
  // 2026-12-10 連続スイープ 0741 #10: 追加・削除中の連打ガード。
  const [busy, setBusy] = useState(false);
  // 2026-12-12 連続スイープ 2341 #24: 行単位の集合にする。
  const [removingIds, setRemovingIds] = useState<Set<string>>(new Set());
  const words: any[] = data?.words || [];

  const add = async () => {
    const w = word.trim();
    if (!w || busy) return;
    setError("");
    setBusy(true);
    try {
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
      setWord((cur) => (cur.trim() === w ? "" : cur));
      // 2026-12-13 連続スイープ 1541 #47: 再取得完了まで busy を保持。
      await mutate();
    } catch {
      // 2026-12-10 連続スイープ 0741 #10: オフライン時など fetch 自体が
      // 失敗しても無言にしない（従来は未処理 rejection）。
      setError("通信に失敗しました。もう一度お試しください");
    } finally {
      setBusy(false);
    }
  };

  const remove = async (id: string) => {
    if (removingIds.has(id)) return;
    setError("");
    setRemovingIds((prev) => new Set(prev).add(id));
    try {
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
      await mutate();
    } catch {
      setError("通信に失敗しました。もう一度お試しください");
    } finally {
      setRemovingIds((prev) => { const next = new Set(prev); next.delete(id); return next; });
    }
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
          disabled={busy}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) add(); }}
        />
        <button className="btn disabled:opacity-50" onClick={add} disabled={busy || !word.trim()}>{busy ? "追加中…" : "追加"}</button>
      </div>
      {error && <div className="text-xs text-red-500 mt-2">{error}</div>}
      {loadError && <div className="text-xs text-red-500 mt-2">ミュートワードの読み込みに失敗しました<button className="underline ml-2" onClick={() => mutate()}>再読み込み</button></div>}
      {!data && !loadError && <div className="text-xs text-muted mt-2">読み込み中…</div>}
      {!loadError && words.length > 0 && (
        <div className="flex flex-wrap gap-2 mt-3">
          {words.map((w) => (
            <span key={w.id} className="inline-flex items-center gap-1 px-2 py-1 rounded-full bg-tertiary text-sm">
              {w.word}
              <button onClick={() => remove(w.id)} disabled={removingIds.has(w.id)} aria-label={`${w.word} を削除`} className="text-muted hover:text-primary disabled:opacity-50">
                <X size={13} />
              </button>
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
