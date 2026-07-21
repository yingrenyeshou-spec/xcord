"use client";
import { useEffect, useRef, useState } from "react";
import { useParams } from "next/navigation";
import { useSession } from "next-auth/react";
import useSWR from "swr";
import { Send, Phone, Video, Pencil, Trash2, Check, CheckCheck, X, CornerUpLeft, PhoneMissed, PhoneOff, PhoneCall, PhoneIncoming } from "lucide-react";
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
import { usePresenceStatus } from "@/hooks/usePresenceStatus";

const fetcher = (url: string) => fetch(url).then((r) => r.json());
const GROUP_WINDOW_MS = 5 * 60 * 1000;

export default function DMChatPage() {
  const params = useParams();
  const otherId = params?.userId as string;
  const { data: session } = useSession();
  const meId = (session?.user as any)?.id;
  const meName = session?.user?.name || "";

  const { data: messages, mutate } = useSWR(otherId ? `/api/dm/${otherId}` : null, fetcher);
  const { data: conversations } = useSWR("/api/dm", fetcher);
  const { data: meData } = useSWR(session?.user ? "/api/me" : null, fetcher);
  const { data: callLogs, mutate: mutateCallLogs } = useSWR(otherId ? `/api/dm/${otherId}/call` : null, fetcher, { refreshInterval: 60000 });
  const partner = conversations?.find((c: any) => c.partner.id === otherId)?.partner;
  const partnerPresence = usePresenceStatus(otherId ? [otherId] : []);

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
      if ((msg.senderId === meId && msg.receiverId === otherId) || (msg.senderId === otherId && msg.receiverId === meId)) {
        mutate((prev: any[] = []) => (prev.some((m) => m.id === msg.id) ? prev : [...prev, msg]), { revalidate: false });
      }
    };
    const onReaction = () => mutate();
    const onTyping = ({ from }: any) => {
      if (from === otherId) {
        setTyping(true);
        setTimeout(() => setTyping(false), 2000);
      }
    };
    s.on("dm:new", onNew);
    s.on("dm:reaction", onReaction);
    s.on("dm:typing", onTyping);
    return () => {
      s.off("dm:new", onNew);
      s.off("dm:reaction", onReaction);
      s.off("dm:typing", onTyping);
    };
  }, [meId, otherId, mutate]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  // 通話終了時に最新の履歴を取り直す
  useEffect(() => {
    if (!otherId) return;
    const onCallEnd = () => { mutateCallLogs(); };
    window.addEventListener("dm:call-ended", onCallEnd);
    return () => window.removeEventListener("dm:call-ended", onCallEnd);
  }, [otherId, mutateCallLogs]);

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
      setText("");
      setImages([]);
      setReplyTo(null);
      mutate((prev: any[] = []) => [...prev, msg], { revalidate: false });
      getSocket().emit("dm:send", { from: meId, to: otherId, message: msg });
    } else if (res.status === 429) {
      alert(msg.error);
    }
  };

  const startEdit = (m: any) => {
    setEditingId(m.id);
    setEditText(m.content);
  };

  const saveEdit = async () => {
    if (!editingId) return;
    const res = await fetch(`/api/dm/messages/${editingId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: editText }),
    });
    if (res.ok) {
      setEditingId(null);
      mutate();
    }
  };

  const deleteMessage = async (msgId: string, skipConfirm = false) => {
    if (!skipConfirm && !confirm("このメッセージを削除しますか?")) return;
    const res = await fetch(`/api/dm/messages/${msgId}`, { method: "DELETE" });
    if (res.ok) mutate((prev: any[] = []) => prev.filter((m) => m.id !== msgId), { revalidate: false });
  };

  const react = async (messageId: string, emoji: string) => {
    const res = await fetch(`/api/dm/${otherId}/reaction`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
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
    // data.callId は API 側で生成された DMCallLog の id。GlobalCallManager にこれを渡す。
    startOutgoingCall(otherId, partnerName, video, meId, meName);
  };

  const otherState = partnerPresence[otherId];
  const otherStatusLabel = typing
    ? "入力中..."
    : otherState?.online
      ? otherState.status === "idle"
        ? "退席中"
        : otherState.status === "dnd"
          ? "取り込み中"
          : "オンライン"
      : partner?.username
        ? `@${partner.username}`
        : "オフライン";

  let lastReadMineIdx = -1;
  messages?.forEach((m: any, i: number) => {
    if (m.senderId === meId && m.read) lastReadMineIdx = i;
  });

  // 通話時間の表示用 (Duration m:ss)
  function formatDuration(sec: number) {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }
  // 通話履歴をメッセージ一覧に埋め込むためのマーカー
  type CallLogLike = {
    id: string; fromId: string; toId: string; video: boolean;
    status: string; startedAt: string; endedAt?: string | null; durationSec?: number;
  };
  function describeCall(log: CallLogLike): { icon: "missed" | "out" | "in" | "declined" | "cancelled" | "failed"; text: string } {
    const isOutgoing = log.fromId === meId;
    const videoText = log.video ? "ビデオ通話" : "音声通話";
    if (log.status === "missed") {
      // 着信側は着信に出ていない = 「不在着信」
      // 発信側は相手が応答しなかった = 「不在着信 (相手に出られなかった)」
      return isOutgoing
        ? { icon: "missed", text: `${videoText} (相手に出られませんでした)` }
        : { icon: "missed", text: `${videoText}の不在着信` };
    }
    if (log.status === "declined") {
      return isOutgoing
        ? { icon: "declined", text: `${videoText} (相手が拒否しました)` }
        : { icon: "declined", text: `${videoText}を拒否しました` };
    }
    if (log.status === "cancelled") {
      return isOutgoing
        ? { icon: "cancelled", text: `${videoText} (発信をキャンセル)` }
        : { icon: "cancelled", text: `${videoText} (発信側がキャンセル)` };
    }
    if (log.status === "failed") {
      return { icon: "failed", text: `${videoText}に失敗` };
    }
    // completed: どちらかが発信、どちらかが着信、通話時間を表示
    const dur = Math.max(0, Number(log.durationSec || 0));
    const durLabel = dur > 0 ? ` (時間 ${formatDuration(dur)})` : "";
    return isOutgoing
      ? { icon: "out", text: `${videoText}${durLabel}` }
      : { icon: "in", text: `${videoText} (着信)${durLabel}` };
  }

  return (
    <div className="flex-1 flex flex-col overflow-hidden discord-chat-shell">
      <header className="discord-chat-header">
        <Link href="/dm" className="discord-chat-back">←</Link>
        <div className="relative shrink-0">
          <Avatar src={partner?.avatarUrl} name={partner?.displayName} size={40} />
          <span className={`presence-dot ${otherState?.online ? otherState.status || "online" : ""}`} />
        </div>
        <div className="flex-1 min-w-0">
          <div className="discord-chat-title">{partner?.displayName || "会話"}</div>
          <div className="discord-chat-subtitle">
            {typing ? (
              <span className="inline-flex items-center gap-1.5 accent font-medium">
                <span className="typing-strip-dots">
                  <span />
                  <span />
                  <span />
                </span>
                {otherStatusLabel}
              </span>
            ) : (
              otherStatusLabel
            )}
          </div>
        </div>
        <div className="flex items-center gap-1">
          <button onClick={() => call(false)} className="discord-chat-header-btn" title="音声通話"><Phone size={18} /></button>
          <button onClick={() => call(true)} className="discord-chat-header-btn" title="ビデオ通話"><Video size={18} /></button>
        </div>
      </header>

      <div className="flex-1 overflow-y-auto discord-chat-scroll">
        {!messages?.length ? (
          <div className="discord-chat-empty">
            <Avatar src={partner?.avatarUrl} name={partner?.displayName} size={84} />
            <h2 className="discord-chat-empty-title">{partner?.displayName || "このユーザー"}との会話を始めよう</h2>
            <p className="discord-chat-empty-copy">メッセージ、画像、返信、通話、リアクション、既読表示はそのまま利用できます。</p>
          </div>
        ) : (
          messages.map((m: any, i: number) => {
            const prev = messages[i - 1];
            const next = messages[i + 1];
            const isMine = m.senderId === meId;
            const isEditing = editingId === m.id;
            const reactions = aggregateReactions(m.reactions, meId);
            const showDateDivider = !prev || !isSameDay(prev.createdAt, m.createdAt);
            const startsBlock = !prev || prev.senderId !== m.senderId || !isSameDay(prev.createdAt, m.createdAt) || timeDiff(prev.createdAt, m.createdAt) > GROUP_WINDOW_MS;
            const endsBlock = !next || next.senderId !== m.senderId || !isSameDay(next.createdAt, m.createdAt) || timeDiff(m.createdAt, next.createdAt) > GROUP_WINDOW_MS;
            const authorName = isMine ? meData?.displayName || meName || "あなた" : m.sender?.displayName || partner?.displayName || "ユーザー";
            const authorAvatar = isMine ? meData?.avatarUrl || (session?.user as any)?.image || null : m.sender?.avatarUrl || partner?.avatarUrl || null;

            return (
              <div key={m.id}>
                {showDateDivider && (
                  <div className="discord-day-divider">
                    <span>{formatDayDivider(m.createdAt)}</span>
                  </div>
                )}

                <div className={`message-row discord-message-row ${startsBlock ? "is-spaced" : "is-compact"}`}>
                  <div className="discord-message-avatar-slot">
                    {endsBlock ? <Avatar src={authorAvatar} name={authorName} size={40} /> : <div className="w-10 h-10" />}
                  </div>

                  <div className="flex-1 min-w-0">
                    {startsBlock ? (
                      <div className="discord-message-heading">
                        <span className="discord-message-author">{authorName}</span>
                        <span className="discord-message-meta">{formatMetaDate(m.createdAt)}</span>
                      </div>
                    ) : null}

                    <div className="relative group/message">
                      {!isEditing && (
                        <div className="message-actions-bar right-0 top-0">
                          <button onClick={() => react(m.id, "👍")} className="message-action-btn" title="リアクション" aria-label="リアクション">
                            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10" /><path d="M8 14s1.5 2 4 2 4-2 4-2" /><line x1="9" y1="9" x2="9.01" y2="9" /><line x1="15" y1="9" x2="15.01" y2="9" /></svg>
                          </button>
                          <button onClick={() => beginReply(m)} className="message-action-btn" title="返信" aria-label="返信"><CornerUpLeft size={16} /></button>
                          {isMine && <button onClick={() => startEdit(m)} className="message-action-btn" title="編集" aria-label="編集"><Pencil size={16} /></button>}
                          {isMine && <span className="message-actions-divider" aria-hidden />}
                          {isMine && <button onClick={(e) => deleteMessage(m.id, e.shiftKey)} className="message-action-btn is-danger" title="削除(Shift+クリックで確認なしで削除)" aria-label="削除"><Trash2 size={16} /></button>}
                        </div>
                      )}

                      <div className={`discord-message-surface ${startsBlock ? "is-block-start" : ""} ${isMine ? "is-self" : "is-other"}`}>
                        {isEditing ? (
                          <div className="flex items-center gap-2 p-2 rounded-xl bg-black/10">
                            <input
                              className="input flex-1"
                              value={editText}
                              onChange={(e) => setEditText(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === "Enter") saveEdit();
                                if (e.key === "Escape") setEditingId(null);
                              }}
                              autoFocus
                            />
                            <button onClick={saveEdit} className="text-white"><Check size={16} /></button>
                            <button onClick={() => setEditingId(null)} className="text-white/80"><X size={16} /></button>
                          </div>
                        ) : (
                          <>
                            {m.replyTo && <ReplyReference message={m.replyTo} mine={isMine} />}
                            {m.content && (
                              <div className="discord-message-text">
                                <MentionText content={m.content} />
                              </div>
                            )}
                            <AttachmentGrid urls={m.images} maxSize={220} />
                            <div className="discord-message-foot">
                              <span title={new Date(m.createdAt).toLocaleString("ja-JP")}>{formatClockTime(m.createdAt)}</span>
                              {m.editedAt ? <span>編集済み</span> : null}
                            </div>
                            <ReactionBar reactions={reactions} onToggle={(emoji) => react(m.id, emoji)} showAddButton={false} />
                          </>
                        )}
                      </div>
                    </div>
                  </div>
                </div>

                {isMine && i === lastReadMineIdx && (
                  <div className="text-[10px] text-muted text-right mt-0.5 mr-5 flex items-center justify-end gap-1">
                    <CheckCheck size={11} /> 既読
                  </div>
                )}
              </div>
            );
          })
        )}
        <div ref={bottomRef} />
      </div>

      <div className="chat-composer discord-chat-composer mobile-composer-shell">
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

function isSameDay(a: Date | string, b: Date | string) {
  const ad = new Date(a);
  const bd = new Date(b);
  return ad.toDateString() === bd.toDateString();
}

function timeDiff(a: Date | string, b: Date | string) {
  return Math.abs(new Date(b).getTime() - new Date(a).getTime());
}

function formatDayDivider(date: Date | string) {
  return new Date(date).toLocaleDateString("ja-JP", {
    year: "numeric",
    month: "long",
    day: "numeric",
    weekday: "short",
  });
}

function formatMetaDate(date: Date | string) {
  return new Date(date).toLocaleString("ja-JP", {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}
