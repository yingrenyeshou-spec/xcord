"use client";
// ノートバー: Instagramのストーリーズ風の横スクロール。
// 問題点だった「コンポーザーがドロップダウンで崩れる」を修正し、
// ノート作成はモーダルダイアログとして表示する。
import { useEffect, useRef, useState } from "react";
import useSWR from "swr";
import { useSession } from "next-auth/react";
import { Plus, Send, Trash2, UsersRound, X, PenLine } from "lucide-react";
import Avatar from "@/components/Avatar";
import { getSocket } from "@/lib/socket";
import { useMeCached } from "@/hooks/useSharedData";

const fetcher = (url: string) => fetch(url).then((r) => r.json());
const MAX_LEN = 60;

export default function NotesBar() {
  const { data: session } = useSession();
  const meId = session?.user?.id;
  // /api/me は SidebarNav が 30 秒でポーリングしているため、ここは
  // キャッシュ読み取りのみ (重複ポーリング防止)。
  const { data: meProfile } = useMeCached();
  const { data, mutate } = useSWR("/api/notes", fetcher, { refreshInterval: 30000 });
  const [modalOpen, setModalOpen] = useState(false);
  const [text, setText] = useState("");
  const [visibility, setVisibility] = useState<"followers" | "close">("followers");
  const [busy, setBusy] = useState(false);

  const notes: any[] = Array.isArray(data) ? data : [];
  const myNote = notes.find((n) => n.authorId === meId);
  const otherNotes = notes.filter((n) => n.authorId !== meId);

  useEffect(() => {
    if (myNote) { setText(myNote.text); setVisibility(myNote.visibility); }
  }, [myNote?.id]);

  useEffect(() => {
    const s = getSocket();
    const onNew = () => mutate();
    s.on("note:new", onNew);
    return () => { s.off("note:new", onNew); };
  }, [mutate]);

  useEffect(() => {
    if (!modalOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setModalOpen(false); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [modalOpen]);

  if (!meId) return null;

  const post = async () => {
    if (!text.trim() || busy) return;
    setBusy(true);
    try {
      const res = await fetch("/api/notes", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: text.trim(), visibility }),
      });
      if (res.ok) { setModalOpen(false); mutate(); }
    } finally { setBusy(false); }
  };

  const remove = async () => {
    setBusy(true);
    try {
      await fetch("/api/notes", { method: "DELETE" });
      setText(""); setModalOpen(false); mutate();
    } finally { setBusy(false); }
  };

  return (
    <>
      {/* ===== ノートスクロールバー ===== */}
      <div className="notes-bar" role="region" aria-label="ノート">
        {/* 自分のノート/作成ボタン */}
        <button
          type="button"
          className="notes-item notes-item-self"
          onClick={() => setModalOpen(true)}
          aria-label={myNote ? "ノートを編集" : "ノートを作成"}
        >
          <div className="notes-avatar-wrap">
            <Avatar
              src={meProfile?.avatarUrl || session?.user?.image}
              name={meProfile?.displayName || session?.user?.name}
              size={52}
            />
            <span className="notes-add-btn" aria-hidden>
              {myNote ? <PenLine size={11} /> : <Plus size={11} />}
            </span>
          </div>
          {myNote ? (
            <span className="notes-bubble">{myNote.text}</span>
          ) : (
            <span className="notes-label">ノートを作成</span>
          )}
        </button>

        {/* 他人のノート */}
        {otherNotes.map((n) => (
          <a key={n.id} href={`/dm/${n.authorId}`} className="notes-item">
            <div className="notes-avatar-wrap">
              <Avatar src={n.author.avatarUrl} name={n.author.displayName} size={52} />
              {/* オンライン感のあるリングを表示 */}
              <span className="notes-ring" aria-hidden />
            </div>
            <span className="notes-bubble notes-bubble-other">{n.text}</span>
          </a>
        ))}
      </div>

      {/* ===== ノート作成モーダル ===== */}
      {modalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          style={{ background: "rgba(0,0,0,0.72)" }}
          onClick={(e) => e.target === e.currentTarget && setModalOpen(false)}
        >
          <div className="notes-modal" role="dialog" aria-modal aria-label="ノートを作成">
            {/* ヘッダー */}
            <div className="notes-modal-header">
              <button
                onClick={() => setModalOpen(false)}
                className="notes-modal-close"
                aria-label="閉じる"
              >
                <X size={18} />
              </button>
              <span className="font-bold text-[15px]">ノートを作成</span>
              <div style={{ width: 32 }} />
            </div>

            {/* 入力エリア */}
            <div className="notes-modal-body">
              <div className="flex items-start gap-3">
                <Avatar
                  src={meProfile?.avatarUrl || session?.user?.image}
                  name={meProfile?.displayName || session?.user?.name}
                  size={40}
                />
                <div className="flex-1">
                  <textarea
                    value={text}
                    onChange={(e) => setText(e.target.value.slice(0, MAX_LEN))}
                    placeholder="今なにしてる？(60文字まで)"
                    rows={3}
                    autoFocus
                    className="notes-modal-textarea"
                  />
                  <div className="flex items-center justify-between mt-2">
                    <span className={`text-xs tabular-nums ${text.length > MAX_LEN * 0.8 ? "text-orange-400" : "text-muted"}`}>
                      {text.length}/{MAX_LEN}
                    </span>
                    {/* 公開範囲 */}
                    <div className="flex items-center gap-1.5">
                      {(["followers","close"] as const).map((v) => (
                        <button
                          key={v}
                          type="button"
                          onClick={() => setVisibility(v)}
                          className={`inline-flex items-center gap-1 text-[11px] px-2.5 py-1 rounded-full border transition-colors
                            ${visibility === v
                              ? "border-[var(--accent)] text-[var(--accent)] bg-[var(--accent)]/10"
                              : "border-app text-muted hover:text-primary"}`}
                        >
                          {v === "followers" ? <><UsersRound size={10} /> フォロワー</> : "親しい友達"}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              </div>
            </div>

            {/* フッター */}
            <div className="notes-modal-footer">
              {myNote && (
                <button
                  onClick={remove}
                  disabled={busy}
                  className="btn-ghost text-sm text-red-400 hover:bg-red-400/10 flex items-center gap-1.5"
                >
                  <Trash2 size={15} /> 削除
                </button>
              )}
              <button
                onClick={post}
                disabled={busy || !text.trim()}
                className="x-post-btn ml-auto"
              >
                <Send size={14} /> {myNote ? "更新" : "シェア"}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
