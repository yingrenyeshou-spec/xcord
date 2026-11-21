"use client";
import { useState } from "react";
import useSWR from "swr";
import { Trash2, Undo2 } from "lucide-react";

// 投稿のゴミ箱タブ (2026-11-21)。設定ページの「ゴミ箱」タブで使う。
// 削除した投稿を一覧し、1件ずつ復元・完全削除できる。
// 復元すると削除前の公開範囲のまま戻る。完全削除は元に戻せない。
// ゴミ箱に入ってから 30日経つと自動で完全削除される。
const fetcher = async (url: string) => {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`読み込みに失敗しました (${r.status})`);
  return r.json();
};

const VISIBILITY_LABEL: Record<string, string> = {
  public: "公開",
  followers: "フォロワー限定",
  close: "親しい友達",
  self: "自分だけ",
};

function formatDate(value: string | null): string {
  if (!value) return "";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleString("ja-JP", { year: "numeric", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

export default function PostTrashTab() {
  const { data: trashed, error, mutate } = useSWR<any[]>("/api/posts/trash", fetcher);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [msg, setMsg] = useState("");

  const restore = async (id: string) => {
    setBusyId(id);
    setMsg("");
    try {
      const res = await fetch(`/api/posts/${id}/restore`, { method: "POST" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setMsg(data.error || "復元に失敗しました");
        return;
      }
      setMsg("投稿を復元しました");
      await mutate();
    } catch {
      setMsg("復元に失敗しました");
    } finally {
      setBusyId(null);
    }
  };

  const removePermanently = async (id: string) => {
    if (!confirm("この投稿を完全に削除しますか？元に戻せません。")) return;
    setBusyId(id);
    setMsg("");
    try {
      const res = await fetch(`/api/posts/${id}/permanent`, { method: "DELETE" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setMsg(data.error || "完全削除に失敗しました");
        return;
      }
      setMsg("投稿を完全に削除しました");
      await mutate();
    } catch {
      setMsg("完全削除に失敗しました");
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="card space-y-4">
      <div>
        <div className="font-bold flex items-center gap-1.5">
          <Trash2 size={16} /> 投稿のゴミ箱
        </div>
        <p className="text-sm text-muted mt-1">
          削除した投稿はここに 30日間残ります。復元すると削除前の公開範囲のまま戻ります。
          30日経つと自動で完全に削除されます。
        </p>
      </div>
      {msg && <div className="settings-toast">{msg}</div>}
      {error && <div className="text-sm text-red-400">ゴミ箱の読み込みに失敗しました</div>}
      {!error && !trashed && <div className="text-sm text-muted">読み込み中…</div>}
      {!error && trashed && trashed.length === 0 && (
        <div className="text-sm text-muted">ゴミ箱は空です。削除した投稿はここに表示されます。</div>
      )}
      {!error && trashed && trashed.length > 0 && (
        <ul className="space-y-3">
          {trashed.map((p: any) => (
            <li key={p.id} className="border border-app rounded-2xl p-3 space-y-2">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-sm whitespace-pre-wrap break-words">{p.content || "(本文なし)"}</p>
                  <div className="text-xs text-muted mt-1 flex flex-wrap gap-x-2">
                    <span>削除: {formatDate(p.deletedAt)}</span>
                    <span>{VISIBILITY_LABEL[p.visibility] || p.visibility}</span>
                    <span className="text-red-400">あと{p.daysLeft}日で完全削除</span>
                  </div>
                </div>
              </div>
              <div className="flex gap-2">
                <button
                  type="button"
                  className="btn-primary text-sm flex items-center gap-1"
                  disabled={busyId === p.id}
                  onClick={() => restore(p.id)}
                >
                  <Undo2 size={14} /> 復元する
                </button>
                <button
                  type="button"
                  className="btn-ghost border border-app text-sm text-red-400"
                  disabled={busyId === p.id}
                  onClick={() => removePermanently(p.id)}
                >
                  完全に削除する
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
