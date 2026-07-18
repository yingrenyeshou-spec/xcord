"use client";
import { useEffect, useRef, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import Link from "next/link";
import useSWR from "swr";
import { useSession } from "next-auth/react";
import {
  Hash, Send, Plus, Users, Volume2, Mic, MicOff, Video, VideoOff, PhoneOff, Headphones,
  Trash2, UserPlus, Settings, Smile, MoreVertical, Pin, Pencil, Search, X, ScreenShare, ScreenShareOff, FolderPlus, UserMinus, ChevronUp, ChevronDown, CornerUpLeft,
} from "lucide-react";
import { getSocket } from "@/lib/socket";
import { timeAgo, formatClockTime } from "@/lib/utils";
import MentionText from "@/components/MentionText";
import MentionInput from "@/components/MentionInput";
import ServerInviteModal from "@/components/ServerInviteModal";
import ServerSettingsModal from "@/components/ServerSettingsModal";
import ImageUploadButton from "@/components/ImageUploadButton";
import Avatar from "@/components/Avatar";
import ReactionBar, { aggregateReactions } from "@/components/ReactionBar";
import { ReplyComposerBanner, ReplyReference } from "@/components/ChatReply";
import { useVoiceChannel } from "@/hooks/useVoiceChannel";
import { usePresence } from "@/hooks/usePresence";
import { hasServerPermission, topColorRole } from "@/lib/permissions";

const fetcher = (url: string) => fetch(url).then((r) => r.json());

export default function ChannelPage() {
  const params = useParams();
  const router = useRouter();
  const serverId = params?.id as string;
  const channelId = params?.channelId as string;
  const { data: session } = useSession();
  const meId = (session?.user as any)?.id;
  const meName = session?.user?.name || "";

  const { data: server, mutate: mutateServer } = useSWR(`/api/servers/${serverId}`, fetcher);
  const currentChannel = server?.channels?.find((c: any) => c.id === channelId);
  const isVoice = currentChannel?.type === "voice";

  // 未読状態(サーバー/チャンネル単位) → チャンネルリストで「新着あり」を whitish にする
  const { data: readStates, mutate: mutateReadStates } = useSWR("/api/read-states", fetcher, { refreshInterval: 8000 });
  const unreadByChannel = new Map<string, number>(
    (readStates?.channels || []).map((c: any) => [c.channelId, c.count])
  );
  const unreadByServer = new Map<string, number>(
    (readStates?.servers || []).map((s: any) => [s.serverId, s.count])
  );
  const mentionsByServer = new Map<string, number>(
    (readStates?.servers || []).map((s: any) => [s.serverId, s.mentions])
  );

  const [showNewChannel, setShowNewChannel] = useState(false);
  const [newChannelName, setNewChannelName] = useState("");
  const [newChannelType, setNewChannelType] = useState<"text" | "voice">("text");
  const [newChannelCategory, setNewChannelCategory] = useState<string | null>(null);
  const [showMembers, setShowMembers] = useState(false);
  const [showChannels, setShowChannels] = useState(false);
  const [showInvite, setShowInvite] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const isOwner = server?.ownerId === meId;
  const me = server?.members?.find((m: any) => m.userId === meId);
  const memberPresence = usePresence((server?.members || []).map((m: any) => m.userId));
  const canManageChannels = isOwner || hasServerPermission("MANAGE_CHANNELS", { isOwner: false, roles: me?.roles || [] });
  const canKick = isOwner || hasServerPermission("KICK_MEMBERS", { isOwner: false, roles: me?.roles || [] });

  const createChannel = async () => {
    if (!newChannelName.trim()) return;
    await fetch(`/api/servers/${serverId}/channels`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: newChannelName, type: newChannelType, categoryId: newChannelCategory }),
    });
    setNewChannelName("");
    setShowNewChannel(false);
    mutateServer();
  };

  const deleteServer = async () => {
    if (!confirm(`「${server?.name}」を削除しますか? この操作は取り消せません。`)) return;
    const res = await fetch(`/api/servers/${serverId}`, { method: "DELETE" });
    if (res.ok) router.push("/home");
  };

  const kickMember = async (memberId: string) => {
    if (!confirm("このメンバーをキックしますか?")) return;
    const res = await fetch(`/api/servers/${serverId}/members/${memberId}`, { method: "DELETE" });
    if (res.ok) mutateServer();
  };

  const addCategory = async () => {
    const name = prompt("カテゴリ名を入力してください");
    if (!name?.trim()) return;
    await fetch(`/api/servers/${serverId}/categories`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name }),
    });
    mutateServer();
  };

  useEffect(() => {
    setShowChannels(false);
    setShowMembers(false);
  }, [channelId]);

  if (!server) return <div className="p-8 text-muted">読み込み中...</div>;

  const categories = server.categories || [];
  const uncategorized = server.channels.filter((c: any) => !c.categoryId);
  const serverUnread = unreadByServer.get(serverId) || 0;
  const serverMentions = mentionsByServer.get(serverId) || 0;
  const onlineMembers = server.members.filter((m: any) => !!memberPresence[m.userId]);
  const offlineMembers = server.members.filter((m: any) => !memberPresence[m.userId]);

  return (
    <div className="flex-1 flex overflow-hidden">
      {/* チャンネルリスト */}
      <aside className={`fixed inset-y-0 left-0 z-40 w-[88vw] max-w-[320px] bg-secondary flex flex-col border-r border-app transform transition-transform duration-200 md:static md:translate-x-0 md:w-60 ${showChannels ? "translate-x-0" : "-translate-x-full md:translate-x-0"}`}>
        <div className={`p-3 border-b border-app font-bold shadow-sm truncate flex items-center justify-between gap-2 ${serverUnread > 0 ? "bg-white/5" : ""}`}>
          <span className="truncate">{server.name}</span>
          <div className="flex items-center gap-1 shrink-0">
            {serverMentions > 0 && (
              <span title={`あなた宛のメンション: ${serverMentions}`} className="bg-red-500 text-white text-[10px] px-1.5 py-0.5 rounded-full animate-scale-in">
                {serverMentions > 99 ? "99+" : serverMentions}
              </span>
            )}
            <button onClick={() => setShowInvite(true)} className="text-muted hover:text-primary" title="友達を招待">
              <UserPlus size={14} />
            </button>
            {isOwner && (
              <button onClick={() => setShowSettings(true)} className="text-muted hover:text-primary" title="サーバー設定">
                <Settings size={14} />
              </button>
            )}
            {isOwner && (
              <button onClick={deleteServer} className="text-muted hover:text-red-400" title="サーバーを削除">
                <Trash2 size={14} />
              </button>
            )}
          </div>
        </div>
        <div className="flex-1 overflow-y-auto p-2 space-y-0.5">
          {canManageChannels && (
            <button onClick={addCategory} className="w-full flex items-center gap-1.5 text-xs text-muted hover:text-primary px-2 py-1">
              <FolderPlus size={13} /> カテゴリを追加
            </button>
          )}
          <ChannelGroup title="未分類" channels={uncategorized} serverId={serverId} channelId={channelId}
            canManage={canManageChannels} onAdd={() => { setNewChannelType("text"); setNewChannelCategory(null); setShowNewChannel(true); }}
            categories={categories} onMutate={mutateServer} unreadByChannel={unreadByChannel} />
          {categories.map((cat: any, i: number) => (
            <CategoryGroup key={cat.id} category={cat} channels={server.channels.filter((c: any) => c.categoryId === cat.id)}
              serverId={serverId} channelId={channelId} canManage={canManageChannels}
              onAdd={() => { setNewChannelType("text"); setNewChannelCategory(cat.id); setShowNewChannel(true); }}
              categories={categories} onMutate={mutateServer} index={i} unreadByChannel={unreadByChannel} />
          ))}
        </div>
      </aside>

      {showChannels && <button className="fixed inset-0 z-30 bg-black/50 md:hidden" onClick={() => setShowChannels(false)} aria-label="チャンネル一覧を閉じる" />}

      {/* メイン */}
      {isVoice ? (
        <VoiceChannelPanel channelId={channelId} channelName={currentChannel.name} meId={meId} meName={meName} setShowChannels={setShowChannels} />
      ) : (
        <TextChannelPanel channelId={channelId} channelName={currentChannel?.name} showMembers={showMembers} setShowMembers={setShowMembers} setShowChannels={setShowChannels}
          serverId={serverId} members={server.members} canManageMessages={isOwner || hasServerPermission("MANAGE_MESSAGES", { isOwner: false, roles: me?.roles || [] })}
          onSeen={() => mutateReadStates()} />
      )}

      {/* メンバー */}
      {showMembers && !isVoice && (
        <aside className={`${showMembers ? "translate-x-0 md:block" : "translate-x-full md:hidden"} fixed inset-y-0 right-0 z-40 w-[88vw] max-w-[320px] bg-secondary border-l border-app p-3 overflow-y-auto space-y-4 transition-transform duration-200 md:static md:w-60`}>
          <div className="text-xs text-muted uppercase">メンバー — {server.members.length}</div>
          <MemberSection
            title={`オンライン — ${onlineMembers.length}`}
            members={onlineMembers}
            memberPresence={memberPresence}
            canKick={canKick}
            kickMember={kickMember}
            ownerId={server.ownerId}
            meId={meId}
          />
          <MemberSection
            title={`オフライン — ${offlineMembers.length}`}
            members={offlineMembers}
            memberPresence={memberPresence}
            canKick={canKick}
            kickMember={kickMember}
            ownerId={server.ownerId}
            meId={meId}
            dimOffline
          />
        </aside>
      )}

      {showMembers && <button className="fixed inset-0 z-30 bg-black/50 md:hidden" onClick={() => setShowMembers(false)} aria-label="メンバー一覧を閉じる" />}

      {showInvite && <ServerInviteModal serverId={serverId} onClose={() => setShowInvite(false)} />}
      {showSettings && (
        <ServerSettingsModal server={server} onClose={() => setShowSettings(false)} onSaved={() => mutateServer()} />
      )}

      {showNewChannel && (
        <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50" onClick={() => setShowNewChannel(false)}>
          <div className="card w-96" onClick={(e) => e.stopPropagation()}>
            <h3 className="font-bold mb-3">新しい{newChannelType === "voice" ? "ボイス" : "テキスト"}チャンネルを作成</h3>
            <input className="input mb-3" placeholder="チャンネル名" value={newChannelName} onChange={(e) => setNewChannelName(e.target.value)} autoFocus />
            <div className="flex gap-2 justify-end">
              <button className="btn-ghost" onClick={() => setShowNewChannel(false)}>キャンセル</button>
              <button className="btn" onClick={createChannel}>作成</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function CategoryGroup({ category, channels, serverId, channelId, canManage, onAdd, categories, onMutate, index, unreadByChannel }: any) {
  const rename = async () => {
    const name = prompt("新しいカテゴリ名", category.name);
    if (!name?.trim()) return;
    await fetch(`/api/servers/${serverId}/categories/${category.id}`, {
      method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name }),
    });
    onMutate();
  };
  const remove = async () => {
    if (!confirm(`カテゴリ「${category.name}」を削除しますか?(中のチャンネルは未分類に戻ります)`)) return;
    await fetch(`/api/servers/${serverId}/categories/${category.id}`, { method: "DELETE" });
    onMutate();
  };
  const swapWith = async (other: any) => {
    await Promise.all([
      fetch(`/api/servers/${serverId}/categories/${category.id}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ position: other.position }),
      }),
      fetch(`/api/servers/${serverId}/categories/${other.id}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ position: category.position }),
      }),
    ]);
    onMutate();
  };

  return (
    <div>
      <div className="flex items-center justify-between text-xs text-muted uppercase px-2 pt-3 pb-1 group">
        <span className="truncate">{category.name}</span>
        <div className="flex items-center gap-1.5 shrink-0">
          {canManage && (
            <>
              {index > 0 && <button onClick={() => swapWith(categories[index - 1])} className="hidden group-hover:inline hover:text-primary" title="上へ"><ChevronUp size={12} /></button>}
              {index < categories.length - 1 && <button onClick={() => swapWith(categories[index + 1])} className="hidden group-hover:inline hover:text-primary" title="下へ"><ChevronDown size={12} /></button>}
              <button onClick={onAdd} className="hover:text-primary" title="チャンネル追加"><Plus size={14} /></button>
              <button onClick={rename} className="hidden group-hover:inline hover:text-primary" title="名前変更"><Pencil size={11} /></button>
              <button onClick={remove} className="hidden group-hover:inline hover:text-red-400" title="削除"><Trash2 size={11} /></button>
            </>
          )}
        </div>
      </div>
      {channels.map((c: any, i: number) => (
        <ChannelRow key={c.id} channel={c} serverId={serverId} channelId={channelId} canManage={canManage} categories={categories} onMutate={onMutate} index={i} siblings={channels} unread={unreadByChannel.get(c.id) || 0} />
      ))}
    </div>
  );
}

function ChannelGroup({ title, channels, serverId, channelId, canManage, onAdd, categories, onMutate, unreadByChannel }: any) {
  if (channels.length === 0 && title === "未分類") return null;
  return (
    <div>
      <div className="flex items-center justify-between text-xs text-muted uppercase px-2 pt-2 pb-1">
        <span>{title}</span>
        {canManage && <button onClick={onAdd} className="hover:text-primary" title="追加"><Plus size={14} /></button>}
      </div>
      {channels.map((c: any, i: number) => (
        <ChannelRow key={c.id} channel={c} serverId={serverId} channelId={channelId} canManage={canManage} categories={categories} onMutate={onMutate} index={i} siblings={channels} unread={unreadByChannel.get(c.id) || 0} />
      ))}
    </div>
  );
}

function ChannelRow({ channel, serverId, channelId, canManage, categories, onMutate, index, siblings, unread }: any) {
  const [menuOpen, setMenuOpen] = useState(false);
  const voice = channel.type === "voice";

  const rename = async () => {
    const name = prompt("新しいチャンネル名", channel.name);
    setMenuOpen(false);
    if (!name?.trim()) return;
    await fetch(`/api/servers/${serverId}/channels/${channel.id}`, {
      method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name }),
    });
    onMutate();
  };
  const moveTo = async (categoryId: string | null) => {
    setMenuOpen(false);
    await fetch(`/api/servers/${serverId}/channels/${channel.id}`, {
      method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ categoryId }),
    });
    onMutate();
  };
  const remove = async () => {
    setMenuOpen(false);
    if (!confirm(`#${channel.name} を削除しますか?`)) return;
    const res = await fetch(`/api/servers/${serverId}/channels/${channel.id}`, { method: "DELETE" });
    if (res.ok) onMutate();
  };
  const swapWith = async (other: any) => {
    setMenuOpen(false);
    await Promise.all([
      fetch(`/api/servers/${serverId}/channels/${channel.id}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ position: other.position ?? 0 }),
      }),
      fetch(`/api/servers/${serverId}/channels/${other.id}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ position: channel.position ?? 0 }),
      }),
    ]);
    onMutate();
  };

  // Discord風: 背景を塗るのではなく「白いドット + 太字」で未読を表現し、選択中は strong 背景
  const isActive = channel.id === channelId;
  const isUnread = unread > 0 && !isActive;
  const baseBg = isActive ? "bg-tertiary text-primary" : isUnread ? "text-primary font-semibold hover:bg-tertiary/60" : "text-muted font-normal hover:bg-tertiary/60 hover:text-primary";

  return (
    <div className={`channel-row-wrap relative group ${isUnread ? "is-unread" : ""}`}>
      <span className="channel-unread-dot" />
      <Link href={`/servers/${serverId}/channels/${channel.id}`}
        className={`flex items-center gap-2 px-2 py-1.5 rounded text-sm truncate transition-colors ${baseBg}`}>
        {voice ? <Volume2 size={16} className="shrink-0" /> : <Hash size={16} className="shrink-0" />}
        <span className="truncate">{channel.name}</span>
        {unread > 0 && !isActive && (
          <span className="ml-auto shrink-0 bg-white text-secondary text-[10px] px-1.5 rounded-full font-bold animate-scale-in">
            {unread > 99 ? "99+" : unread}
          </span>
        )}
        {canManage && (
          <button onClick={(e) => { e.preventDefault(); setMenuOpen((v) => !v); }}
            className="ml-1 opacity-0 group-hover:opacity-100 hover:text-primary shrink-0">
            <MoreVertical size={13} />
          </button>
        )}
      </Link>
      {menuOpen && (
        <div className="absolute right-0 top-full mt-0.5 bg-secondary border border-app rounded-lg shadow-xl z-20 w-40 py-1 text-sm">
          {index > 0 && <button onClick={() => swapWith(siblings[index - 1])} className="w-full text-left px-3 py-1.5 hover:bg-tertiary flex items-center gap-2"><ChevronUp size={13} /> 上へ移動</button>}
          {index < siblings.length - 1 && <button onClick={() => swapWith(siblings[index + 1])} className="w-full text-left px-3 py-1.5 hover:bg-tertiary flex items-center gap-2"><ChevronDown size={13} /> 下へ移動</button>}
          <button onClick={rename} className="w-full text-left px-3 py-1.5 hover:bg-tertiary flex items-center gap-2"><Pencil size={13} /> 名前を変更</button>
          <div className="px-3 py-1 text-xs text-muted">カテゴリへ移動</div>
          <button onClick={() => moveTo(null)} className="w-full text-left px-3 py-1.5 hover:bg-tertiary">未分類</button>
          {categories.map((cat: any) => (
            <button key={cat.id} onClick={() => moveTo(cat.id)} className="w-full text-left px-3 py-1.5 hover:bg-tertiary truncate">{cat.name}</button>
          ))}
          <button onClick={remove} className="w-full text-left px-3 py-1.5 hover:bg-tertiary text-red-400 flex items-center gap-2"><Trash2 size={13} /> 削除</button>
        </div>
      )}
    </div>
  );
}

function MemberSection({ title, members, memberPresence, canKick, kickMember, ownerId, meId, dimOffline = false }: any) {
  return (
    <div>
      <div className="text-[11px] text-muted uppercase mb-2">{title}</div>
      <div className="space-y-1">
        {members.length === 0 && <div className="text-xs text-muted px-1">該当ユーザーはいません</div>}
        {members.map((m: any) => {
          const colorRole = topColorRole(m.roles);
          const online = !!memberPresence[m.userId];
          return (
            <div key={m.id} className={`flex items-center gap-2 p-1.5 rounded hover:bg-tertiary text-sm group ${dimOffline && !online ? "opacity-60" : ""}`}>
              <Link href={`/profile/${m.user.username}`} className="flex items-center gap-2 min-w-0 flex-1">
                <div className="relative shrink-0">
                  <Avatar src={m.user.avatarUrl} name={m.user.displayName} size={32} />
                  <span className={`absolute right-0 bottom-0 w-3 h-3 rounded-full border-2 border-secondary ${online ? "bg-emerald-400" : "bg-slate-500"}`} />
                </div>
                <div className="truncate min-w-0">
                  <div className="truncate" style={colorRole ? { color: colorRole.color } : undefined}>{m.user.displayName}</div>
                  <div className="text-xs text-muted truncate">{colorRole?.name || m.role} · {online ? "オンライン" : "オフライン"}</div>
                </div>
              </Link>
              {canKick && m.userId !== ownerId && m.userId !== meId && (
                <button onClick={() => kickMember(m.id)} title="キック" className="shrink-0 text-muted hover:text-red-400 opacity-0 group-hover:opacity-100 transition-opacity">
                  <UserMinus size={14} />
                </button>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function TextChannelPanel({ channelId, channelName, showMembers, setShowMembers, setShowChannels, serverId, members, canManageMessages, onSeen }: any) {
  const { data: session } = useSession();
  const meId = (session?.user as any)?.id;
  const { data: messages, mutate } = useSWR(`/api/channels/${channelId}/messages`, fetcher);
  const [text, setText] = useState("");
  const [images, setImages] = useState<string[]>([]);
  const [showEmoji, setShowEmoji] = useState(false);
  const [showSearch, setShowSearch] = useState(false);
  const [showPinned, setShowPinned] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editText, setEditText] = useState("");
  const [replyTo, setReplyTo] = useState<any | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);

  // チャンネルを開いたらサーバー/チャンネルの既読を進めて赤丸/新着ハイライトを消す
  useEffect(() => {
    fetch("/api/read-states", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ channelId }),
    }).then(() => onSeen?.());
  }, [channelId, onSeen]);

  const colorByUserId = new Map<string, string | null>(
    (members || []).map((m: any) => [m.userId, topColorRole(m.roles)?.color || null])
  );

  const { data: searchResults } = useSWR(
    showSearch && searchQuery.trim() ? `/api/channels/${channelId}/messages?q=${encodeURIComponent(searchQuery)}` : null,
    fetcher
  );

  useEffect(() => {
    const s = getSocket();
    s.emit("join:channel", channelId);
    const onNew = (msg: any) => {
      if (msg.channelId !== channelId) return;
      mutate((prev: any[] = []) => (prev.some((m) => m.id === msg.id) ? prev : [...prev, msg]), { revalidate: false });
    };
    const onReaction = () => mutate();
    s.on("channel:new", onNew);
    s.on("channel:reaction", onReaction);
    return () => { s.emit("leave:channel", channelId); s.off("channel:new", onNew); s.off("channel:reaction", onReaction); };
  }, [channelId, mutate]);

  useEffect(() => { if (!showSearch) bottomRef.current?.scrollIntoView({ behavior: "smooth" }); }, [messages, showSearch]);

  const send = async () => {
    if (!text.trim() && images.length === 0) return;
    const res = await fetch(`/api/channels/${channelId}/messages`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: text, images, replyToId: replyTo?.id || null }),
    });
    const data = await res.json();
    if (res.ok) {
      setText(""); setImages([]); setReplyTo(null);
      const { _notif, ...msg } = data;
      mutate((prev: any[] = []) => [...prev, msg], { revalidate: false });
      getSocket().emit("channel:send", { channelId, message: msg });
      if (_notif?.recipients?.length) {
        for (const uid of _notif.recipients) {
          getSocket().emit("notify", {
            to: uid,
            notification: {
              type: "mention",
              actor: { id: msg.user.id, username: msg.user.username, displayName: msg.user.displayName, avatarUrl: msg.user.avatarUrl },
              serverId: _notif.serverId,
              entityId: _notif.channelId,
              contextLabel: _notif.contextLabel,
              preview: _notif.preview,
              createdAt: new Date().toISOString(),
              read: false,
            },
          });
        }
      }
    } else if (res.status === 429) {
      alert(data.error);
    }
  };

  const react = async (messageId: string, emoji: string) => {
    const res = await fetch(`/api/channels/${channelId}/messages/${messageId}/reaction`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ emoji }),
    });
    const data = await res.json();
    if (res.ok) { mutate(); getSocket().emit("channel:reaction", { channelId, data }); }
  };

  const insertEmoji = (name: string) => {
    setText((t) => `${t}:${name}: `);
    setShowEmoji(false);
  };

  const startEdit = (m: any) => { setEditingId(m.id); setEditText(m.content); };
  const saveEdit = async () => {
    if (!editingId) return;
    const res = await fetch(`/api/channels/${channelId}/messages/${editingId}`, {
      method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ content: editText }),
    });
    if (res.ok) { setEditingId(null); mutate(); }
  };
  const deleteMessage = async (msgId: string) => {
    if (!confirm("このメッセージを削除しますか?")) return;
    const res = await fetch(`/api/channels/${channelId}/messages/${msgId}`, { method: "DELETE" });
    if (res.ok) mutate((prev: any[] = []) => prev.filter((m) => m.id !== msgId), { revalidate: false });
  };
  const togglePin = async (m: any) => {
    const res = await fetch(`/api/channels/${channelId}/messages/${m.id}`, {
      method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ pinned: !m.pinned }),
    });
    if (res.ok) mutate();
  };

  const beginReply = (m: any) => {
    setReplyTo(m);
    setEditingId(null);
  };

  const list = showSearch && searchQuery.trim() ? searchResults : messages;

  return (
    <section className="flex-1 flex flex-col bg-primary">
      <header className="border-b border-app p-3 flex items-center gap-2">
        <button onClick={() => setShowChannels(true)} className="text-muted hover:text-primary md:hidden" title="チャンネル一覧">
          <MoreVertical size={18} />
        </button>
        <Hash size={20} className="text-muted" />
        <div className="font-bold truncate">{channelName}</div>
        <div className="ml-auto flex items-center gap-3 shrink-0">
          <button onClick={() => setShowPinned(true)} className="text-muted hover:text-primary" title="ピン留めされたメッセージ">
            <Pin size={18} />
          </button>
          <button onClick={() => setShowSearch((v) => !v)} className={`hover:text-primary ${showSearch ? "text-primary" : "text-muted"}`} title="検索">
            <Search size={18} />
          </button>
          <button onClick={() => setShowMembers(!showMembers)} className="text-muted hover:text-primary" title="メンバー">
            <Users size={18} />
          </button>
        </div>
      </header>
      {showSearch && (
        <div className="border-b border-app p-2 flex items-center gap-2">
          <input autoFocus className="input flex-1" placeholder="このチャンネル内を検索..." value={searchQuery} onChange={(e) => setSearchQuery(e.target.value)} />
          <button onClick={() => { setShowSearch(false); setSearchQuery(""); }} className="text-muted hover:text-primary"><X size={16} /></button>
        </div>
      )}
      <div className="flex-1 overflow-y-auto p-4">
        {showSearch && searchQuery.trim() && list?.length === 0 && <div className="text-muted text-center">「{searchQuery}」に一致するメッセージは見つかりませんでした</div>}
        {!showSearch && list?.length === 0 && <div className="text-muted text-center">#{channelName} の最初のメッセージを送信しよう</div>}
        {list?.map((m: any, idx: number) => {
          const reactions = aggregateReactions(m.reactions, meId);
          const isMine = m.user.id === meId;
          const isEditing = editingId === m.id;
          const prevMsg = !(showSearch && searchQuery.trim()) ? list[idx - 1] : null;
          const grouped = !!prevMsg && prevMsg.user.id === m.user.id &&
            new Date(m.createdAt).getTime() - new Date(prevMsg.createdAt).getTime() < 5 * 60 * 1000;
          return (
            <div key={m.id} className={`flex gap-3 hover:bg-secondary/40 p-1 rounded group relative ${grouped ? "mt-0.5" : "mt-2"}`}>
              {grouped ? (
                <div className="w-9 shrink-0 flex items-start justify-center">
                  <span className="text-[10px] text-muted opacity-0 group-hover:opacity-100 mt-1 select-none">
                    {formatClockTime(m.createdAt)}
                  </span>
                </div>
              ) : (
                <Avatar src={m.user.avatarUrl} name={m.user.displayName} size={36} />
              )}
              <div className="flex-1 min-w-0">
                {!grouped && (
                  <div className="flex items-baseline gap-2">
                    <Link href={`/profile/${m.user.username}`} className="font-medium hover:underline"
                      style={colorByUserId.get(m.user.id) ? { color: colorByUserId.get(m.user.id) as string } : undefined}>
                      {m.user.displayName}
                    </Link>
                    <span className="text-xs text-muted">{timeAgo(m.createdAt)}</span>
                    {m.editedAt && <span className="text-xs text-muted">(編集済み)</span>}
                    {m.pinned && <Pin size={11} className="text-muted" />}
                  </div>
                )}
                {grouped && (m.pinned || m.editedAt) && (
                  <div className="flex items-baseline gap-1.5">
                    {m.pinned && <Pin size={11} className="text-muted" />}
                    {m.editedAt && <span className="text-[10px] text-muted">(編集済み)</span>}
                  </div>
                )}
                {m.replyTo && <ReplyReference message={m.replyTo} mine={isMine} />}
                {isEditing ? (
                  <div className="flex gap-2 mt-1">
                    <input className="input flex-1" value={editText} onChange={(e) => setEditText(e.target.value)}
                      onKeyDown={(e) => { if (e.key === "Enter") saveEdit(); if (e.key === "Escape") setEditingId(null); }} autoFocus />
                    <button className="btn text-sm" onClick={saveEdit}>保存</button>
                    <button className="btn-ghost text-sm" onClick={() => setEditingId(null)}>キャンセル</button>
                  </div>
                ) : (
                  <MentionText content={m.content} />
                )}
                {m.images?.length > 0 && (
                  <div className="flex gap-1 flex-wrap mt-1">
                    {m.images.map((img: string, i: number) => (
                      <img key={i} src={img} className="max-w-[220px] max-h-[220px] rounded-lg object-cover" alt="" />
                    ))}
                  </div>
                )}
                <ReactionBar reactions={reactions} onToggle={(emoji) => react(m.id, emoji)} />
              </div>
              {!isEditing && (
                <div className="message-actions absolute top-1 right-1 hidden group-hover:flex items-center gap-1 bg-secondary border border-app rounded shadow px-1">
                  <button onClick={() => beginReply(m)} className="p-1 text-muted hover:text-primary" title="返信"><CornerUpLeft size={13} /></button>
                  {(isMine || canManageMessages) && <button onClick={() => togglePin(m)} className="p-1 text-muted hover:text-primary" title={m.pinned ? "ピン留めを外す" : "ピン留め"}><Pin size={13} /></button>}
                  {isMine && <button onClick={() => startEdit(m)} className="p-1 text-muted hover:text-primary" title="編集"><Pencil size={13} /></button>}
                  {(isMine || canManageMessages) && <button onClick={() => deleteMessage(m.id)} className="p-1 text-muted hover:text-red-400" title="削除"><Trash2 size={13} /></button>}
                </div>
              )}
            </div>
          );
        })}
        <div ref={bottomRef} />
      </div>
      <div className="p-3 border-t border-app space-y-2 relative mobile-composer-shell">
        {showEmoji && <ServerEmojiPicker onSelect={insertEmoji} onClose={() => setShowEmoji(false)} />}
        {replyTo && <ReplyComposerBanner message={replyTo} onClear={() => setReplyTo(null)} />}
        <div className="flex items-center gap-2">
          <ImageUploadButton images={images} setImages={setImages} />
          <button onClick={() => setShowEmoji((v) => !v)} className="text-muted hover:text-primary" title="サーバー絵文字">
            <Smile size={18} />
          </button>
        </div>
        <div className="flex gap-2 items-end mobile-composer-row">
          <MentionInput
            className="input flex-1"
            placeholder={`#${channelName} にメッセージを送信`}
            value={text}
            onChange={setText}
            onSubmit={send}
          />
          <button className="btn shrink-0" onClick={send}><Send size={16} /></button>
        </div>
      </div>
      {showPinned && <PinnedMessagesModal channelId={channelId} onClose={() => setShowPinned(false)} />}
    </section>
  );
}

function PinnedMessagesModal({ channelId, onClose }: { channelId: string; onClose: () => void }) {
  const { data: pinned } = useSWR(`/api/channels/${channelId}/messages/pinned`, fetcher);
  return (
    <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50" onClick={onClose}>
      <div className="card w-[420px] max-h-[70vh] flex flex-col" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between mb-3">
          <h3 className="font-bold flex items-center gap-2"><Pin size={16} /> ピン留めされたメッセージ</h3>
          <button onClick={onClose} className="text-muted hover:text-primary"><X size={18} /></button>
        </div>
        <div className="overflow-y-auto flex-1 space-y-3">
          {pinned?.length === 0 && <div className="text-sm text-muted">ピン留めされたメッセージはありません</div>}
          {pinned?.map((m: any) => (
            <div key={m.id} className="flex gap-2">
              <Avatar src={m.user.avatarUrl} name={m.user.displayName} size={28} />
              <div className="min-w-0">
                <div className="text-sm font-medium">{m.user.displayName} <span className="text-xs text-muted font-normal">{timeAgo(m.createdAt)}</span></div>
                {m.replyTo && <ReplyReference message={m.replyTo} className="mb-2" />}
                <div className="text-sm break-words">{m.content}</div>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function ServerEmojiPicker({ onSelect, onClose }: { onSelect: (name: string) => void; onClose: () => void }) {
  const { data: emojis } = useSWR("/api/emojis", fetcher);
  return (
    <div className="absolute bottom-full mb-2 left-3 bg-secondary border border-app rounded-lg shadow-xl p-2 w-72 max-h-56 overflow-y-auto z-20">
      {(!emojis || emojis.length === 0) && (
        <div className="text-xs text-muted p-2">利用できるサーバー絵文字がありません(サーバー設定から追加できます)</div>
      )}
      <div className="grid grid-cols-6 gap-1">
        {emojis?.map((e: any) => (
          <button key={e.id} onClick={() => onSelect(e.name)} title={`:${e.name}:`}
            className="aspect-square rounded hover:bg-tertiary flex items-center justify-center">
            <img src={e.imageUrl} className="w-6 h-6 object-contain" alt={e.name} />
          </button>
        ))}
      </div>
      <button onClick={onClose} className="text-xs text-muted hover:text-primary mt-1">閉じる</button>
    </div>
  );
}

function VoiceChannelPanel({ channelId, channelName, meId, meName, setShowChannels }: any) {
  const { joined, localStream, peers, videoEnabled, audioEnabled, screenSharing, join, leave, toggleVideo, toggleAudio, toggleScreenShare } = useVoiceChannel();
  const localVideoRef = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    if (localVideoRef.current && localStream) localVideoRef.current.srcObject = localStream;
  }, [localStream]);

  useEffect(() => () => { if (joined) leave(); }, [channelId]); // eslint-disable-line

  return (
    <section className="flex-1 flex flex-col bg-primary">
      <header className="border-b border-app p-3 flex items-center gap-2">
        <button onClick={() => setShowChannels(true)} className="text-muted hover:text-primary md:hidden" title="チャンネル一覧">
          <MoreVertical size={18} />
        </button>
        <Volume2 size={20} className="text-muted" />
        <div className="font-bold truncate">{channelName}</div>
        <span className="text-muted text-sm ml-2">{peers.length + (joined ? 1 : 0)}人が参加中</span>
      </header>

      <div className="flex-1 overflow-y-auto p-6">
        <div className="grid grid-cols-2 md:grid-cols-3 gap-4">
          {joined && (
            <div className="relative aspect-video bg-tertiary rounded-lg overflow-hidden flex items-center justify-center">
              {videoEnabled || screenSharing ? (
                <video ref={localVideoRef} autoPlay playsInline muted className="w-full h-full object-cover" />
              ) : (
                <div className="w-16 h-16 rounded-full accent-bg flex items-center justify-center text-white text-xl font-bold">{meName?.[0]?.toUpperCase()}</div>
              )}
              <span className="absolute bottom-2 left-2 text-xs bg-black/60 text-white px-2 py-0.5 rounded flex items-center gap-1">
                {screenSharing && <ScreenShare size={11} />} {meName} (あなた)
              </span>
              {!audioEnabled && <MicOff size={14} className="absolute top-2 right-2 text-red-400" />}
            </div>
          )}
          {peers.map((p) => (
            <PeerTile key={p.socketId} peer={p} />
          ))}
        </div>
        {!joined && (
          <div className="text-center text-muted mt-10">
            <Volume2 size={40} className="mx-auto mb-3 opacity-50" />
            まだ誰もボイスチャンネルに参加していません
          </div>
        )}
      </div>

      <div className="p-4 border-t border-app flex items-center justify-center gap-3">
        {!joined ? (
          <>
            <button onClick={() => join(channelId, meId, meName, false)} className="btn flex items-center gap-2">
              <Headphones size={16} /> 音声のみで参加
            </button>
            <button onClick={() => join(channelId, meId, meName, true)} className="btn flex items-center gap-2">
              <Video size={16} /> ビデオ付きで参加
            </button>
          </>
        ) : (
          <>
            <button onClick={toggleAudio} className={`w-11 h-11 rounded-full flex items-center justify-center ${audioEnabled ? "bg-secondary" : "bg-red-500 text-white"}`}>
              {audioEnabled ? <Mic size={18} /> : <MicOff size={18} />}
            </button>
            <button onClick={toggleVideo} className={`w-11 h-11 rounded-full flex items-center justify-center ${videoEnabled ? "bg-secondary" : "bg-tertiary text-muted"}`}>
              {videoEnabled ? <Video size={18} /> : <VideoOff size={18} />}
            </button>
            <button onClick={toggleScreenShare} className={`w-11 h-11 rounded-full flex items-center justify-center ${screenSharing ? "accent-bg text-white" : "bg-secondary"}`} title="画面共有">
              {screenSharing ? <ScreenShareOff size={18} /> : <ScreenShare size={18} />}
            </button>
            <button onClick={leave} className="w-11 h-11 rounded-full bg-red-500 text-white flex items-center justify-center hover:bg-red-600">
              <PhoneOff size={18} />
            </button>
          </>
        )}
      </div>
    </section>
  );
}

function PeerTile({ peer }: { peer: any }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  useEffect(() => { if (videoRef.current && peer.stream) videoRef.current.srcObject = peer.stream; }, [peer.stream]);
  return (
    <div className="relative aspect-video bg-tertiary rounded-lg overflow-hidden flex items-center justify-center">
      {peer.video && peer.stream ? (
        <video ref={videoRef} autoPlay playsInline className="w-full h-full object-cover" />
      ) : (
        <div className="w-16 h-16 rounded-full accent-bg flex items-center justify-center text-white text-xl font-bold">{peer.name?.[0]?.toUpperCase()}</div>
      )}
      <span className="absolute bottom-2 left-2 text-xs bg-black/60 text-white px-2 py-0.5 rounded flex items-center gap-1">
        {peer.screenSharing && <ScreenShare size={11} />} {peer.name}
      </span>
      {peer.audio === false && <MicOff size={14} className="absolute top-2 right-2 text-red-400" />}
    </div>
  );
}
