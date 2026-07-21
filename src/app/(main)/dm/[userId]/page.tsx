"use client";
import { useEffect, useRef, useState } from "react";
import { useParams } from "next/navigation";
import { useSession } from "next-auth/react";
import useSWR from "swr";
import { Send, Phone, Video, Pencil, Trash2, Check, CheckCheck, X, CornerUpLeft } from "lucide-react";
import { getSocket } from "@/lib/socket";
import { formatClockTime } from "@/lib/utils";
import Link from "next/link";
import MentionText from "@/components/MentionText";
import MentionInput from "@/components/MentionInput";
import ImageUploadButton from "@/components/ImageUploadButton";
import AttachmentGrid from "@/components/AttachmentGrid";
import ReactionBar, { aggregateReactions } from "@/components/ReactionBar";
import { ReplyComposerBanner, ReplyReference } from "@/components/ChatReply";
import { startOutgoingCall } from "@/components/GlobalCallManager";
import Avatar from "@/components/Avatar";
import { runChatCommand } from "@/lib/chatCommands";

const fetcher = (url: string) => fetch(url).then((r) => r.json());

export default function DMChatPage() {
  const params = useParams();
  const otherId = params?.userId as string;
  const { data: session } = useSession();
  const meId = (session?.user as any)?.id;
  const meName = session?.user?.name || "";

  const { data: messages, mutate } = useSWR(otherId ? `/api/dm/${otherId}` : null, fetcher);
  const { data: conversations } = useSWR("/api/dm", fetcher);
  const partner = conversations?.find((c: any) => c.partner.id === otherId)?.partner;
  const [text, setText] = useState("");
  const [images, setImages] = useState<string[]>([]);
  const [typing, setTyping] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editText, setEditText] = useState("");
  const [replyTo, setReplyTo] = useState<any | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!meId || !otherId) return;
    const s = getSocket();
    s.emit("join:dm", { a: meId, b: otherId });
    const onNew = (msg: any) => {
      if ((msg.senderId === meId && msg.receiverId === otherId) ||
          (msg.senderId === otherId && msg.receiverId === meId)) {
        mutate((prev: any[] = []) => (prev.some((m) => m.id === msg.id) ? prev : [...prev, msg]), { revalidate: false });
      }
    };
    const onReaction = () => mutate();
    const onTyping = ({ from }: any) => { if (from === otherId) { setTyping(true); setTimeout(() => setTyping(false), 2000); } };
    s.on("dm:new", onNew);
    s.on("dm:reaction", onReaction);
    s.on("dm:typing", onTyping);
    return () => { s.off("dm:new", onNew); s.off("dm:reaction", onReaction); s.off("dm:typing", onTyping); };
  }, [meId, otherId, mutate]);

  useEffect(() => { bottomRef.current?.scrollIntoView({ behavior: "smooth" }); }, [messages]);

  const send = async () => {
    if (!text.trim() && images.length === 0) return;
    const finalText = runChatCommand(text) ?? text;
    const res = await fetch(`/api/dm/${otherId}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: finalText, images, replyToId: replyTo?.id || null }),
    });
    const msg = await res.json();
    if (res.ok) {
      setText(""); setImages([]); setReplyTo(null);
      mutate((prev: any[] = []) => [...prev, msg], { revalidate: false });
      getSocket().emit("dm:send", { from: meId, to: otherId, message: msg });
    } else if (res.status === 429) {
      alert(msg.error);
    }
  };

  const startEdit = (m: any) => { setEditingId(m.id); setEditText(m.content); };
  const saveEdit = async () => {
    if (!editingId) return;
    const res = await fetch(`/api/dm/messages/${editingId}`, {
      method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ content: editText }),
    });
    if (res.ok) { setEditingId(null); mutate(); }
  };
  const deleteMessage = async (msgId: string, skipConfirm = false) => {
    if (!skipConfirm && !confirm("このメッセージを削除しますか?")) return;
    const res = await fetch(`/api/dm/messages/${msgId}`, { method: "DELETE" });
    if (res.ok) mutate((prev: any[] = []) => prev.filter((m) => m.id !== msgId), { revalidate: false });
  };

  const react = async (messageId: string, emoji: string) => {
    const res = await fetch(`/api/dm/${otherId}/reaction`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ messageId, emoji }),
    });
    const data = await res.json();
    if (res.ok) {
      mutate();
      getSocket().emit("dm:reaction", { from: meId, to: otherId, data });
    }
  };

  const beginReply = (m: any) => {
    setReplyTo(m);
    setEditingId(null);
  };

  const call = async (video: boolean) => {
    const partnerName = partner?.displayName || messages?.find((m: any) => m.senderId === otherId)?.sender?.displayName || "通話";
    const res = await fetch(`/api/dm/${otherId}/call`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ video }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      alert(data.error || "通話を開始できませんでした");
      return;
    }
    startOutgoingCall(otherId, partnerName, video, meId, meName);
  };

  return (
    <div className="flex-1 flex flex-col overflow-hidden">
      <header className="border-b border-app p-3 flex items-center gap-3">
        <Link href="/dm" className="text-muted hover:text-primary">←</Link>
        <Avatar src={partner?.avatarUrl} name={partner?.displayName} size={36} />
        <div className="flex-1">
          <div className="font-bold">{partner?.displayName || "会話"}</div>
          <div className="text-xs text-muted h-4 flex items-center">
            {typing ? (
              <span className="inline-flex items-center gap-1.5 accent font-medium">
                <span className="typing-strip-dots">
                  <span /><span /><span />
                </span>
                入力中...
              </span>
            ) : (
              `@${partner?.username || ""}`
            )}
          </div>
        </div>
        <button onClick={() => call(false)} className="text-muted hover:accent p-2" title="音声通話"><Phone size={18} /></button>
        <button onClick={() => call(true)} className="text-muted hover:accent p-2" title="ビデオ通話"><Video size={18} /></button>
      </header>
      <div className="flex-1 overflow-y-auto p-4 space-y-2">
        {(() => {
          let lastReadMineIdx = -1;
          messages?.forEach((m: any, i: number) => { if (m.senderId === meId && m.read) lastReadMineIdx = i; });
          return messages?.map((m: any, i: number) => {
          const reactions = aggregateReactions(m.reactions, meId);
          const isMine = m.senderId === meId;
          const isEditing = editingId === m.id;
          return (
            <div key={m.id}>
              <div className={`flex ${isMine ? "justify-end" : "justify-start"} group items-center gap-1 relative`}>
                {!isEditing && (
                  <div className={`hidden group-hover:inline-flex items-center gap-0.5 self-center ${isMine ? "order-first" : "order-last"} bg-secondary/80 border border-app rounded-md shadow-sm backdrop-blur px-0.5`}>
                    <button onClick={() => react(m.id, "👍")} className="message-action-btn" title="リアクション" aria-label="リアクション">
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10"/><path d="M8 14s1.5 2 4 2 4-2 4-2"/><line x1="9" y1="9" x2="9.01" y2="9"/><line x1="15" y1="9" x2="15.01" y2="9"/></svg>
                    </button>
                    <button onClick={() => beginReply(m)} className="message-action-btn" title="返信" aria-label="返信"><CornerUpLeft size={16} /></button>
                    {isMine && <button onClick={() => startEdit(m)} className="message-action-btn" title="編集" aria-label="編集"><Pencil size={16} /></button>}
                    {isMine && <span className="message-actions-divider" aria-hidden />}
                    {isMine && <button onClick={(e) => deleteMessage(m.id, e.shiftKey)} className="message-action-btn is-danger" title="削除(Shift+クリックで確認なしで削除)" aria-label="削除"><Trash2 size={16} /></button>}
                  </div>
                )}
                <div className={`max-w-[70%] px-3 py-2 rounded-2xl ${isMine ? "accent-bg text-white" : "bg-secondary"}`}>
                  {isEditing ? (
                    <div className="flex items-center gap-1">
                      <input className="input flex-1" value={editText} onChange={(e) => setEditText(e.target.value)}
                        onKeyDown={(e) => { if (e.key === "Enter") saveEdit(); if (e.key === "Escape") setEditingId(null); }} autoFocus />
                      <button onClick={saveEdit} className="text-white"><Check size={16} /></button>
                      <button onClick={() => setEditingId(null)} className="text-white"><X size={16} /></button>
                    </div>
                  ) : (
                    <>
                      {m.replyTo && <ReplyReference message={m.replyTo} mine={isMine} />}
                      {m.content && <div className="message-content"><MentionText content={m.content} /></div>}
                      <AttachmentGrid urls={m.images} maxSize={180} />
                      <div className={`text-[10px] mt-1 ${isMine ? "text-white/70" : "text-muted"}`}>
                        {formatClockTime(m.createdAt)}{m.editedAt ? " (編集済み)" : ""}
                      </div>
                      <ReactionBar reactions={reactions} onToggle={(emoji) => react(m.id, emoji)} showAddButton={false} />
                      <div className={`absolute top-0 hidden group-hover:block ${isMine ? "right-full mr-2" : "left-full ml-2"}`}>
                        <ReactionBar reactions={[]} onToggle={(emoji) => react(m.id, emoji)} showAddButton={true} />
                      </div>
                    </>
                  )}
                </div>
              </div>
              {isMine && i === lastReadMineIdx && (
                <div className="text-[10px] text-muted text-right mt-0.5 flex items-center justify-end gap-1">
                  <CheckCheck size={11} /> 既読
                </div>
              )}
            </div>
          );
          });
        })()}
        <div ref={bottomRef} />
      </div>
      <div className="chat-composer">
        {replyTo && (
          <div className="chat-composer-reply">
            <ReplyComposerBanner message={replyTo} onClear={() => setReplyTo(null)} />
          </div>
        )}
        {images.length > 0 && (
          <div className="chat-composer-attachments">
            <ImageUploadButton images={images} setImages={setImages} />
          </div>
        )}
        <div className="chat-composer-row">
          {images.length === 0 && <ImageUploadButton images={images} setImages={setImages} />}
          <MentionInput
            className="chat-composer-input"
            placeholder={`@${partner?.username || "相手"} にメッセージを送信`}
            value={text}
            onChange={(value) => {
              setText(value);
              getSocket().emit("dm:typing", { from: meId, to: otherId });
            }}
            onSubmit={send}
          />
          <button className="chat-composer-send shrink-0" onClick={send} disabled={!text.trim() && images.length === 0} aria-label="送信"><Send size={16} /></button>
        </div>
      </div>
    </div>
  );
}
