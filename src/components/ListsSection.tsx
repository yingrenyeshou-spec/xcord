"use client";
import { useState } from "react";
import useSWR from "swr";
import Link from "next/link";
import { ListPlus, Trash2, Globe, Lock } from "lucide-react";

// 2026-11-22 1541 #13: 失敗時に throw する。従来は !r.ok で undefined を返し、
  // !lists の「読み込み中...」表示が永久に残った。
const fetcher = async (url: string) => {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`読み込みに失敗しました (${r.status})`);
  return r.json();
};

// P2-3: 自分のプロフィールに出すリスト管理 (所有者のみ)。
// 作成・一覧・削除だけをここに置き、タイムラインとメンバー編集は /lists/[id] で行う。
export default function ListsSection({ hideForm = false }: { hideForm?: boolean } = {}) {
  const { data: lists, error: listsError, mutate } = useSWR("/api/lists", fetcher);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [showForm, setShowForm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const createList = async () => {
    const trimmed = name.trim();
    if (!trimmed || busy) return;
    setBusy(true);
    setError(null);
    const res = await fetch("/api/lists", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: trimmed, description: description.trim() || null }),
    });
    const data = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) {
      setError(data.error || "作成に失敗しました");
      return;
    }
    setName("");
    setDescription("");
    setShowForm(false);
    await mutate();
  };

  const deleteList = async (id: string, listName: string) => {
    if (!confirm(`リスト「${listName}」を削除しますか?`)) return;
    const res = await fetch(`/api/lists/${id}`, { method: "DELETE" });
    const data = await res.json().catch(() => ({}));
    if (res.ok) await mutate();
    // B6 (2026-11-18 23:41): 失敗時に無言だった。createList と同じく
    // setError で表示する。
    else setError(data.error || "削除に失敗しました");
  };

  return (
    <section className="border-t border-app mt-5 pt-4">
      <div className="flex items-center justify-between px-1 mb-2">
        <h2 className="font-bold flex items-center gap-2"><ListPlus size={18} /> リスト</h2>
        {!hideForm && (
          <button onClick={() => setShowForm((v) => !v)} className="text-sm text-[var(--accent)] hover:underline">
            {showForm ? "閉じる" : "+ 新しいリスト"}
          </button>
        )}
      </div>
      {showForm && !hideForm && (
        <div className="mb-3 px-1 space-y-2">
          <div className="flex items-center gap-2">
            <input
              className="input flex-1"
              placeholder="リスト名 (例: 仲のいい友達)"
              value={name}
              maxLength={50}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") createList(); }}
            />
            <button onClick={createList} disabled={busy || !name.trim()} className="btn disabled:opacity-50">作成</button>
          </div>
          <input
            className="input w-full"
            placeholder="説明文 (任意・200字まで)"
            value={description}
            maxLength={200}
            onChange={(e) => setDescription(e.target.value)}
          />
        </div>
      )}
      {error && <div className="text-sm text-red-400 px-1 mb-2">{error}</div>}
      {!lists && !listsError && <div className="text-sm text-muted px-1">読み込み中...</div>}
      {listsError && (
        <div className="text-sm text-red-400">
          リストの読み込みに失敗しました
          <button onClick={() => mutate()} className="block mt-1 text-[var(--accent)] hover:underline">再試行する</button>
        </div>
      )}
      {lists?.length === 0 && <div className="text-sm text-muted px-1">まだリストがありません。気になるユーザーをまとめてタイムラインで見られます。</div>}
      <div className="space-y-1">
        {lists?.map((l: any) => (
          <div key={l.id} className="flex items-center gap-3 px-3 py-2 rounded-2xl hover:bg-tertiary">
            <Link href={`/lists/${l.id}`} className="flex-1 min-w-0">
              <div className="font-medium truncate flex items-center gap-1.5">
                {l.name}
                {l.isPublic ? (
                  <span className="inline-flex items-center gap-0.5 text-[10px] text-muted shrink-0" title="公開リスト"><Globe size={11} /> 公開</span>
                ) : (
                  <span className="inline-flex items-center gap-0.5 text-[10px] text-muted shrink-0" title="非公開リスト"><Lock size={11} /> 非公開</span>
                )}
              </div>
              <div className="text-xs text-muted truncate">
                メンバー {l._count?.members ?? 0}人
                {l.members?.length > 0 && ` · ${l.members.map((m: any) => m.user?.displayName).filter(Boolean).join("、")}`}
              </div>
            </Link>
            <button onClick={() => deleteList(l.id, l.name)} className="text-muted hover:text-red-400 p-1" title="リストを削除" aria-label="リストを削除">
              <Trash2 size={16} />
            </button>
          </div>
        ))}
      </div>
    </section>
  );
}
