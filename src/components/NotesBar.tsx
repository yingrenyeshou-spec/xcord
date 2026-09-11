"use client";
import { useEffect, useRef, useState } from "react";
import useSWR from "swr";
import { useSession } from "next-auth/react";
import { Send, Trash2 } from "lucide-react";
import Avatar from "@/components/Avatar";
import { getSocket } from "@/lib/socket";

const fetcher = (url: string) => fetch(url).then((r) => r.json());
const MAX_LEN = 60;

export default function NotesBar() {
  const { data: session } = useSession();
  const meId = session?.user?.id;
  const { data: meProfile } = useSWR(meId ? "/api/me" : null, fetcher, { refreshInterval: 60000 });
  const { data, mutate } = useSWR("/api/notes", fetcher, { refreshInterval: 30000 });
  const [composerOpen, setComposerOpen] = useState(false);
  const [text, setText] = useState("");
  const [visibility, setVisibility] = useState<"followers" | "close">("followers");
  const [busy, setBusy] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  const notes: any[] = Array.isArray(data) ? data : [];
  const myNote = notes.find((n) => n.authorId === meId);
  const otherNotes = notes.filter((n) => n.authorId !== meId);

  useEffect(() => {
    if (!composerOpen) return;
    const onClick = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setComposerOpen(false);
    };
    document.addEventListener("mousedown", onClick);
    return () => document.removeEventListener("mousedown", onClick);
  }, [composerOpen]);

  useEffect(() => {
    if (myNote) {
      setText(myNote.text);
      setVisibility(myNote.visibility);
    }
  }, [myNote?.id]);

  useEffect(() => {
    const s = getSocket();
    const onNew = () => mutate();
    s.on("note:new", onNew);
    return () => { s.off("note:new", onNew); };
  }, [mutate]);

  if (!meId) return null;

  const post = async () => {
    if (!text.trim() || busy) return;
    setBusy(true);
    try {
      const res = await fetch("/api/notes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: text.trim(), visibility }),
      });
      if (res.ok) {
        setComposerOpen(false);
        mutate();
      }
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    setBusy(true);
    try {
      await fetch("/api/notes", { method: "DELETE" });
      setText("");
      setComposerOpen(false);
      mutate();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex gap-3 overflow-x-auto px-3 py-3 border-b border-app scrollbar-thin">
      <div ref={rootRef} className="relative shrink-0">
        <button className="flex flex-col items-center gap-1 w-16" onClick={() => setComposerOpen((v) => !v)}>
          <div className="relative">
            <Avatar src={meProfile?.avatarUrl || session?.user?.image} name={meProfile?.displayName || session?.user?.name} size={48} />
          </div>
          {myNote && (
            <span className="note-preview-bubble max-w-[92px] truncate bg-tertiary border border-app rounded-full px-2 py-0.5 text-[10px] shadow-sm">
              {myNote.text}
            </span>
          )}
          <span className="text-[11px] text-muted truncate w-full text-center">{myNote ? "自分のノート" : "ノートを作成"}</span>
        </button>

        {composerOpen && (
          <div className="absolute top-full left-0 mt-2 w-64 rounded-2xl border border-app bg-secondary shadow-2xl p-3 z-30">
            <textarea
              value={text}
              onChange={(e) => setText(e.target.value.slice(0, MAX_LEN))}
              placeholder="今なにしてる?"
              rows={2}
              autoFocus
              className="w-full bg-tertiary rounded-xl px-3 py-2 text-sm outline-none resize-none"
            />
            <div className="flex items-center justify-between mt-2">
              <div className="flex gap-1">
                <button
                  onClick={() => setVisibility("followers")}
                  className={`text-[11px] px-2 py-1 rounded-full border ${visibility === "followers" ? "border-[var(--accent)] accent" : "border-app text-muted"}`}
                >
                  フォロワー
                </button>
                <button
                  onClick={() => setVisibility("close")}
                  className={`text-[11px] px-2 py-1 rounded-full border ${visibility === "close" ? "border-[var(--accent)] accent" : "border-app text-muted"}`}
                >
                  親しい友達
                </button>
              </div>
              <span className="text-[10px] text-muted">{text.length}/{MAX_LEN}</span>
            </div>
            <div className="flex items-center gap-2 mt-2">
              {myNote && (
                <button onClick={remove} disabled={busy} className="text-muted hover:text-red-400 p-1.5" title="削除">
                  <Trash2 size={16} />
                </button>
              )}
              <button
                onClick={post}
                disabled={busy || !text.trim()}
                className="flex-1 accent-bg text-white rounded-full py-1.5 text-sm font-semibold flex items-center justify-center gap-1.5 disabled:opacity-50"
              >
                <Send size={14} /> シェア
              </button>
            </div>
          </div>
        )}
      </div>

      {otherNotes.map((n) => (
        <a key={n.id} href={`/dm/${n.authorId}`} className="flex flex-col items-center gap-1 shrink-0 w-16">
          <div className="relative">
            <Avatar src={n.author.avatarUrl} name={n.author.displayName} size={48} />
          </div>
          <span className="note-preview-bubble max-w-[92px] truncate bg-tertiary border border-app rounded-full px-2 py-0.5 text-[10px] shadow-sm">
            {n.text}
          </span>
          <span className="text-[11px] truncate w-full text-center">{n.author.displayName}</span>
        </a>
      ))}
    </div>
  );
}
