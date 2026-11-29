"use client";
// 親しい友達 (Close Friends) 管理ページ
// - 現在指定中の相手を一覧・解除
// - ユーザー名で検索して追加 (相手には通知されない)
import useSWR from "swr";
import Link from "next/link";
import { useRef, useState } from "react";
import { Star, X, Search, ArrowLeft } from "lucide-react";
import Avatar from "@/components/Avatar";

// 2026-11-22 1541 #12: 失敗時に throw する。従来は {error} が [] 扱いになり、
  // 一覧取得失敗時に「まだ誰も追加されていません」と誤表示された。
const fetcher = async (url: string) => {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`読み込みに失敗しました (${r.status})`);
  return r.json();
};

export default function CloseFriendsSettingsPage() {
  const { data, error, mutate, isLoading } = useSWR("/api/close-friends", fetcher);
  const [q, setQ] = useState("");
  const [results, setResults] = useState<any[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState("");
  const [adding, setAdding] = useState<string | null>(null);
  const [addError, setAddError] = useState("");
  const [removeError, setRemoveError] = useState("");
  const searchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const list: any[] = Array.isArray(data) ? data : [];
  const closeIds = new Set(list.map((c) => c.user.id));

  const search = async (value: string) => {
    setQ(value);
    if (searchTimer.current) clearTimeout(searchTimer.current);
    if (!value.trim()) {
      setResults([]);
      return;
    }
    // 入力のたびに API を叩かないよう 300ms 待つ。
    searchTimer.current = setTimeout(async () => {
      setSearching(true);
      setSearchError("");
      try {
        const res = await fetch(`/api/users/search?q=${encodeURIComponent(value.trim())}`);
        if (!res.ok) throw new Error(`検索に失敗しました (${res.status})`);
        const data = await res.json();
        setResults(Array.isArray(data) ? data.slice(0, 8) : []);
      } catch {
        // 2026-11-22 1541 #12: 検索の失敗を無言の 0 件とせず、エラーを表示する。
        setSearchError("検索に失敗しました。もう一度お試しください");
        setResults([]);
      } finally {
        setSearching(false);
      }
    }, 300);
  };

  const add = async (username: string) => {
    setAdding(username);
    setAddError("");
    try {
      const res = await fetch("/api/close-friends", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setAddError(data.error || "追加に失敗しました");
        return;
      }
      mutate();
      setQ("");
      setResults([]);
    } catch {
      // 2026-11-29 連続スイープ 0741 #9: 従来は try/finally のみで
      // fetch throw 時に未処理 reject になり、addError も表示されなかった。
      setAddError("追加に失敗しました");
    } finally {
      setAdding(null);
    }
  };

  const remove = async (username: string) => {
    setRemoveError("");
    const res = await fetch(`/api/close-friends/${username}`, { method: "DELETE" });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      setRemoveError(data.error || "解除に失敗しました");
      return;
    }
    mutate();
  };

  return (
    <div className="flex-1 overflow-y-auto p-6 max-w-2xl mx-auto w-full space-y-6">
      <div>
        <Link href="/settings" className="text-sm accent hover:underline inline-flex items-center gap-1">
          <ArrowLeft size={13} /> 設定に戻る
        </Link>
      </div>

      <div className="card">
        <div className="flex items-start gap-3">
          <span
            className="mt-0.5 w-10 h-10 rounded-full inline-flex items-center justify-center shrink-0"
            style={{ background: "rgba(76,195,138,.18)", color: "#4CC38A" }}
          >
            <Star size={18} fill="currentColor" />
          </span>
          <div>
            <h1 className="text-lg font-bold">親しい友達</h1>
            <p className="text-sm text-muted mt-1">
              ここに追加した相手だけが、あなたの
              <span className="mx-1 inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full border border-app text-[11px]" style={{ color: "#4CC38A" }}>
                <Star size={11} fill="currentColor" /> 親しい友達
              </span>
              限定の投稿を見られます。追加や解除は相手に通知されません。
            </p>
          </div>
        </div>
      </div>

      {/* 追加 */}
      <div className="card">
        <h2 className="text-sm font-bold mb-2 flex items-center gap-1.5">
          <Search size={14} /> 追加する
        </h2>
        <input
          className="input w-full"
          placeholder="ユーザー名で検索 (例: yuki)"
          value={q}
          onChange={(e) => search(e.target.value)}
        />
        {searching && <div className="text-xs text-muted mt-2">検索中…</div>}
        {searchError && <div className="text-xs text-red-500 mt-2">{searchError}</div>}
        {addError && <div className="text-xs text-red-500 mt-2">{addError}</div>}
        {results.length > 0 && (
          <div className="mt-3 rounded-xl border border-app divide-y divide-app overflow-hidden">
            {results.map((u) => {
              const already = closeIds.has(u.id);
              return (
                <div key={u.id} className="flex items-center gap-3 px-3 py-2">
                  <Avatar src={u.avatarUrl} name={u.displayName} size={36} />
                  <div className="flex-1 min-w-0">
                    <div className="font-semibold text-sm truncate">{u.displayName}</div>
                    <div className="text-xs text-muted truncate">@{u.username}</div>
                  </div>
                  {already ? (
                    <span className="text-[11px] text-muted">追加済み</span>
                  ) : (
                    <button
                      onClick={() => add(u.username)}
                      disabled={adding === u.username}
                      className="btn py-1 px-3 text-xs inline-flex items-center gap-1"
                    >
                      <Star size={12} /> 追加
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* 現在の親しい友達 */}
      <div className="card">
        <h2 className="text-sm font-bold mb-2 flex items-center justify-between">
          <span className="inline-flex items-center gap-1.5">
            <Star size={14} style={{ color: "#4CC38A" }} fill="currentColor" />
            親しい友達に指定中
          </span>
          <span className="text-xs text-muted tabular-nums">{list.length} 人</span>
        </h2>
        {removeError && <div className="text-xs text-red-500 mt-2">{removeError}</div>}
        {error && (
          <div className="text-xs text-red-500">
            親しい友達の読み込みに失敗しました
            <button onClick={() => mutate()} className="block mt-1 text-[var(--accent)] hover:underline">再試行する</button>
          </div>
        )}
        {isLoading && <div className="text-xs text-muted">読み込み中…</div>}
        {!isLoading && !error && list.length === 0 && (
          <div className="text-sm text-muted py-4 text-center">
            まだ誰も追加されていません。上の検索から追加してください。
          </div>
        )}
        <div className="divide-y divide-app">
          {list.map((c) => (
            <div key={c.id} className="flex items-center gap-3 py-2">
              <Link href={`/profile/${c.user.username}`} className="shrink-0">
                <Avatar src={c.user.avatarUrl} name={c.user.displayName} size={40} />
              </Link>
              <div className="flex-1 min-w-0">
                <Link href={`/profile/${c.user.username}`} className="font-semibold text-sm hover:underline">
                  {c.user.displayName}
                </Link>
                <div className="text-xs text-muted truncate">@{c.user.username}</div>
              </div>
              <button
                onClick={() => remove(c.user.username)}
                className="icon-action icon-action-round text-muted hover:text-red-400"
                title="親しい友達から解除"
              >
                <X size={16} />
              </button>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
