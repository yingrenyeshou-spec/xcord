"use client";
import { useRef, useState } from "react";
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
  // 2026-12-07 blitz C2 (2341 #9): 429 時に無限リトライしないよう
  // shouldRetryOnError: false を付ける (探索ページの検索キーと同じ方式)。
  const { data: lists, error: listsError, mutate } = useSWR("/api/lists", fetcher, { shouldRetryOnError: false });
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  // 2026-11-28 日次 #17: /lists と同じ公開チェック（サーバー既定は非公開）。
  const [isPublic, setIsPublic] = useState(false);
  const [showForm, setShowForm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // 2026-11-28 日次 #21: 削除中の二重送信ガード。
  // 2026-12-12 連続スイープ 2341 #24: 行単位の集合にする。
  const [deletingIds, setDeletingIds] = useState<Set<string>>(new Set());
  // #43: 送信完了時に「送信後に編集されたか」を読むための最新値 ref。
  const formRef = useRef({ name, description, isPublic });
  formRef.current = { name, description, isPublic };

  // 2026-12-10 連続スイープ 2341 #3: フォームを閉じるときは入力中の
  // 名前・説明・公開チェックもリセットする。従来は setShowForm のみで、
  // 作成せずに閉じると下書きが残り、次回開くと前回の入力が表示された。
  // 2026-12-11 連続スイープ 0741 #10: エラーも一緒に消す。エラー表示は
  // フォームの外に描かれるため、従来は作成失敗後に閉じても古いエラーが
  // 残り、次回開いたときも表示された（HighlightsSection は実施済み）。
  const toggleForm = () => {
    if (showForm) {
      setName("");
      setDescription("");
      setIsPublic(false);
      setError(null);
    }
    setShowForm((v) => !v);
  };

  const createList = async () => {
    const trimmed = name.trim();
    if (!trimmed || busy) return;
    // 2026-12-13 連続スイープ 1541 #43: 送信値を控え、成功時は
    // 送信後に編集されていない項目だけクリアする。
    const sentName = name;
    const sentDescription = description;
    const sentIsPublic = isPublic;
    setBusy(true);
    setError(null);
    // 2026-11-29 連続スイープ 2341 S1: try/catch＋finally 化。従来は素の
    // await fetch で、通信失敗時に busy=true のまま固まり未処理 reject になった。
    try {
      const res = await fetch("/api/lists", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: trimmed, description: sentDescription.trim() || null, isPublic: sentIsPublic }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error || "作成に失敗しました");
        return;
      }
      // #43: 送信中に編集した内容は消さず、フォームも閉じない。
      const cur = formRef.current;
      const editedDuringSend = cur.name !== sentName || cur.description !== sentDescription || cur.isPublic !== sentIsPublic;
      if (cur.name === sentName) setName("");
      if (cur.description === sentDescription) setDescription("");
      if (cur.isPublic === sentIsPublic) setIsPublic(false);
      if (!editedDuringSend) setShowForm(false);
      await mutate();
    } catch {
      setError("作成に失敗しました。通信を確認してもう一度お試しください");
    } finally {
      setBusy(false);
    }
  };

  const deleteList = async (id: string, listName: string) => {
    // 2026-11-28 日次 #21: 削除中の二重送信を防ぐ。従来は 2 回目の
    // DELETE が 404 になり「リストが見つかりません」と出ていた。
    if (deletingIds.has(id)) return;
    if (!confirm(`リスト「${listName}」を削除しますか?`)) return;
    setDeletingIds((prev) => new Set(prev).add(id));
    // 2026-11-29 連続スイープ 2341 S1: catch を付け、通信失敗時も setError
    // で表示する。従来は try/finally のみで失敗が無言だった。
    try {
      const res = await fetch(`/api/lists/${id}`, { method: "DELETE" });
      const data = await res.json().catch(() => ({}));
      if (res.ok) await mutate();
      // B6 (2026-11-18 23:41): 失敗時に無言だった。createList と同じく
      // setError で表示する。
      else setError(data.error || "削除に失敗しました");
    } catch {
      setError("削除に失敗しました。通信を確認してもう一度お試しください");
    } finally {
      setDeletingIds((prev) => { const next = new Set(prev); next.delete(id); return next; });
    }
  };

  return (
    <section className="border-t border-app mt-5 pt-4">
      <div className="flex items-center justify-between px-1 mb-2">
        <h2 className="font-bold flex items-center gap-2"><ListPlus size={18} /> リスト</h2>
        {!hideForm && (
          <button onClick={toggleForm} className="text-sm text-[var(--accent)] hover:underline">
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
              disabled={busy}
              maxLength={50}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) createList(); }}
            />
            <label className="inline-flex items-center gap-1.5 text-sm shrink-0 cursor-pointer">
              <input type="checkbox" checked={isPublic} disabled={busy} onChange={(e) => setIsPublic(e.target.checked)} />
              公開
            </label>
            <button onClick={createList} disabled={busy || !name.trim()} className="btn disabled:opacity-50">作成</button>
          </div>
          <input
            className="input w-full"
            placeholder="説明文 (任意・200字まで)"
            value={description}
            disabled={busy}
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
                {/* 2026-11-28 日次 #19: 先頭 5 人だけのとき残り人数を出す。 */}
                {(l._count?.members ?? 0) > (l.members?.length ?? 0) && ` 他${(l._count?.members ?? 0) - (l.members?.length ?? 0)}人`}
              </div>
            </Link>
            <button onClick={() => deleteList(l.id, l.name)} disabled={deletingIds.has(l.id)} className="text-muted hover:text-red-400 p-1 disabled:opacity-50" title="リストを削除" aria-label="リストを削除">
              <Trash2 size={16} />
            </button>
          </div>
        ))}
      </div>
    </section>
  );
}
