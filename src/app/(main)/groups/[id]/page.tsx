"use client";
import { useEffect, useRef, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import { useSession } from "next-auth/react";
import useSWR from "swr";
import Link from "next/link";
import { Send, Users, Pencil, Trash2, LogOut, UserPlus, CornerUpLeft } from "lucide-react";
import { getSocket } from "@/lib/socket";
import { timeAgo, formatClockTime } from "@/lib/utils";
import MentionText from "@/components/MentionText";
import MentionInput from "@/components/MentionInput";
import ImageUploadButton from "@/components/ImageUploadButton";
import { ReplyComposerBanner, ReplyReference } from "@/components/ChatReply";
import Avatar from "@/components/Avatar";

const fetcher = (url: string) => fetch(url).then((r) => r.json());

export default function GroupChatPage() {
  const params = useParams();
  const router = useRouter();
  const groupId = params?.id as string;
  const { data: session } = useSession();
  const meId = (session?.user as any)?.id;

  const { data: group, mutate: mutateGroup } = useSWR(groupId ? `/api/groups/${groupId}` : null, fetcher);
  const { data: messages, mutate } = useSWR(groupId ? `/api/groups/${groupId}/messages` : null, fetcher);
  const [text, setText] = useState("");
  const [images, setImages] = useState<string[]>([]);
  const [showMembers, setShowMembers] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editText, setEditText] = useState("");
  const [replyTo, setReplyTo] = useState<any | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!groupId) return;
    const s = getSocket();
    s.emit("join:group", groupId);
    const onNew = ({ conversationId, message }: any) => {
      if (conversationId !== groupId) return;
      mutate((prev: any[] = []) => (prev.some((m) => m.id === message.id) ? prev : [...prev, message]), { revalidate: false });
    };
    s.on("group:new", onNew);
    return () => { s.emit("leave:group", groupId); s.off("group:new", onNew); };
  }, [groupId, mutate]);

  useEffect(() => { bottomRef.current?.scrollIntoView({ behavior: "smooth" }); }, [messages]);

  const send = async () => {
    if (!text.trim() && images.length === 0) return;
    const res = await fetch(`/api/groups/${groupId}/messages`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ content: text, images, replyToId: replyTo?.id || null }),
    });
    const msg = await res.json();
    if (res.ok) {
      setText(""); setImages([]); setReplyTo(null);
      mutate((prev: any[] = []) => [...prev, msg], { revalidate: false });
      getSocket().emit("group:send", { conversationId: groupId, message: msg });
    } else if (res.status === 429) {
      alert(msg.error);
    }
  };

  const startEdit = (m: any) => { setEditingId(m.id); setEditText(m.content); };
  const saveEdit = async () => {
    if (!editingId) return;
    const res = await fetch(`/api/groups/${groupId}/messages/${editingId}`, {
      method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ content: editText }),
    });
    if (res.ok) { setEditingId(null); mutate(); }
  };
  const deleteMessage = async (msgId: string) => {
    if (!confirm("このメッセージを削除しますか?")) return;
    const res = await fetch(`/api/groups/${groupId}/messages/${msgId}`, { method: "DELETE" });
    if (res.ok) mutate((prev: any[] = []) => prev.filter((m) => m.id !== msgId), { revalidate: false });
  };

  const leaveGroup = async () => {
    if (!confirm("このグループを退出しますか?")) return;
    const res = await fetch(`/api/groups/${groupId}`, { method: "DELETE" });
    if (res.ok) router.push("/dm");
  };

  const beginReply = (m: any) => {
    setReplyTo(m);
    setEditingId(null);
  };

  const groupName = group?.name || group?.members?.map((m: any) => m.user.displayName).join(", ") || "グループ";

  return (
    <div className="flex-1 flex overflow-hidden">
      <div className="flex-1 flex flex-col overflow-hidden">
        <header className="border-b border-app p-3 flex items-center gap-3">
          <Link href="/dm" className="text-muted hover:text-primary">←</Link>
          <div className="w-9 h-9 rounded-full accent-bg flex items-center justify-center text-white shrink-0">
            <Users size={16} />
          </div>
          <div className="flex-1 min-w-0">
            <div className="font-bold truncate">{groupName}</div>
            <div className="text-xs text-muted">{group?.members?.length || 0}人のメンバー</div>
          </div>
          <button onClick={() => setShowMembers(!showMembers)} className="text-muted hover:text-primary p-2" title="メンバー"><Users size={18} /></button>
        </header>
        <div className="flex-1 overflow-y-auto p-4">
          {messages?.length === 0 && <div className="text-muted text-center">最初のメッセージを送信しよう</div>}
          {messages?.map((m: any, idx: number) => {
            const isMine = m.senderId === meId;
            const isEditing = editingId === m.id;
            const prevMsg = messages[idx - 1];
            const grouped = !!prevMsg && prevMsg.senderId === m.senderId &&
              new Date(m.createdAt).getTime() - new Date(prevMsg.createdAt).getTime() < 5 * 60 * 1000;
            return (
              <div key={m.id} className={`flex gap-2 group ${isMine ? "justify-end" : "justify-start"} ${grouped ? "mt-0.5" : "mt-2"}`}>
                {!isMine && (
                  grouped ? (
                    <div className="w-7 shrink-0 flex items-end justify-center">
                      <span className="text-[9px] text-muted opacity-0 group-hover:opacity-100 select-none">
                        {formatClockTime(m.createdAt)}
                      </span>
                    </div>
                  ) : (
                    <Avatar src={m.sender.avatarUrl} name={m.sender.displayName} size={28} />
                  )
                )}
                <div className="max-w-[70%]">
                  {!isMine && !grouped && <div className="text-xs text-muted mb-0.5">{m.sender.displayName}</div>}
                  <div className={`flex items-center gap-1 ${isMine ? "flex-row-reverse" : ""}`}>
                    <div className={`px-3 py-2 rounded-2xl ${isMine ? "accent-bg text-white" : "bg-secondary"}`}>
                      {isEditing ? (
                        <div className="flex items-center gap-1">
                          <input className="input" value={editText} onChange={(e) => setEditText(e.target.value)}
                            onKeyDown={(e) => { if (e.key === "Enter") saveEdit(); if (e.key === "Escape") setEditingId(null); }} autoFocus />
                        </div>
                      ) : (
                        <>
                          {m.replyTo && <ReplyReference message={m.replyTo} mine={isMine} />}
                          {m.content && <MentionText content={m.content} />}
                          {m.images?.length > 0 && (
                            <div className="flex gap-1 flex-wrap mt-1">
                              {m.images.map((img: string, i: number) => (
                                <img key={i} src={img} className="max-w-[180px] max-h-[180px] rounded-lg object-cover" alt="" />
                              ))}
                            </div>
                          )}
                          <div className={`text-[10px] mt-1 ${isMine ? "text-white/70" : "text-muted"}`}>
                            {timeAgo(m.createdAt)}{m.editedAt ? " (編集済み)" : ""}
                          </div>
                        </>
                      )}
                    </div>
                    {!isEditing && (
                      <div className="hidden group-hover:flex items-center gap-1">
                        <button onClick={() => beginReply(m)} className="text-muted hover:text-primary p-1" title="返信"><CornerUpLeft size={12} /></button>
                        {isMine && <button onClick={() => startEdit(m)} className="text-muted hover:text-primary p-1"><Pencil size={12} /></button>}
                        {isMine && <button onClick={() => deleteMessage(m.id)} className="text-muted hover:text-red-400 p-1"><Trash2 size={12} /></button>}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
          <div ref={bottomRef} />
        </div>
        <div className="border-t border-app p-3 space-y-2">
          {replyTo && <ReplyComposerBanner message={replyTo} onClear={() => setReplyTo(null)} />}
          <ImageUploadButton images={images} setImages={setImages} />
          <div className="flex gap-2">
            <MentionInput className="input flex-1" placeholder="メッセージを入力... (@でメンション)" value={text} onChange={setText} onSubmit={send} />
            <button className="btn" onClick={send}><Send size={16} /></button>
          </div>
        </div>
      </div>

      {showMembers && (
        <aside className="w-64 bg-secondary border-l border-app p-3 overflow-y-auto">
          <div className="text-xs text-muted uppercase mb-2">メンバー — {group?.members?.length || 0}</div>
          {group?.members?.map((m: any) => (
            <div key={m.id} className="flex items-center gap-2 p-1.5 rounded hover:bg-tertiary text-sm">
              <Avatar src={m.user.avatarUrl} name={m.user.displayName} size={28} />
              <span className="truncate">{m.user.displayName}</span>
            </div>
          ))}
          <AddMemberBox groupId={groupId} onAdded={() => mutateGroup()} />
          <button onClick={leaveGroup} className="w-full mt-3 text-sm text-red-400 hover:bg-red-500/10 rounded p-2 flex items-center gap-2">
            <LogOut size={14} /> グループを退出
          </button>
        </aside>
      )}
    </div>
  );
}

function AddMemberBox({ groupId, onAdded }: { groupId: string; onAdded: () => void }) {
  const [q, setQ] = useState("");
  const { data: users } = useSWR(q ? `/api/users/search?q=${encodeURIComponent(q)}` : null, fetcher);

  const add = async (userId: string) => {
    const res = await fetch(`/api/groups/${groupId}/members`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ userId }),
    });
    if (res.ok) { setQ(""); onAdded(); }
  };

  return (
    <div className="mt-3 border-t border-app pt-3">
      <div className="text-xs text-muted uppercase mb-1.5 flex items-center gap-1"><UserPlus size={12} /> メンバーを追加</div>
      <input className="input text-sm" placeholder="ユーザーを検索" value={q} onChange={(e) => setQ(e.target.value)} />
      {q && users?.length > 0 && (
        <div className="mt-1.5 space-y-1 max-h-32 overflow-y-auto">
          {users.map((u: any) => (
            <button key={u.id} onClick={() => add(u.id)} className="w-full flex items-center gap-2 p-1.5 rounded hover:bg-tertiary text-left text-sm">
              <Avatar src={u.avatarUrl} name={u.displayName} size={24} />
              {u.displayName}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
