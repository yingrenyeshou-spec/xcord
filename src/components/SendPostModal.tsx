"use client";
import { useMemo, useState } from "react";
import useSWR from "swr";
import { useSession } from "next-auth/react";
import { X, Search, Users, Hash, Send, Check } from "lucide-react";
import Avatar from "./Avatar";
import { getSocket } from "@/lib/socket";

const fetcher = (url: string) => fetch(url).then((r) => r.json());

type SendTarget = {
  key: string; // "dm:<userId>" | "group:<conversationId>" | "channel:<channelId>"
  kind: "dm" | "group" | "channel";
  targetId: string;
  label: string;
  sub?: string;
  avatarLabel: string;
  avatarUrl?: string | null;
};

export default function SendPostModal({
  postUrl,
  postAuthorName,
  onClose,
}: {
  postUrl: string;
  postAuthorName?: string;
  onClose: () => void;
}) {
  const { data: session } = useSession();
  const meId = session?.user?.id;

  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<Map<string, SendTarget>>(new Map());
  const [comment, setComment] = useState("");
  const [sending, setSending] = useState(false);
  const [done, setDone] = useState(false);
  const [failCount, setFailCount] = useState(0);

  const { data: dmList } = useSWR("/api/dm", fetcher);
  const { data: groupList } = useSWR("/api/groups", fetcher);
  const { data: serverList } = useSWR("/api/servers", fetcher);
  const trimmedQuery = query.trim();
  const { data: searchResults } = useSWR(
    trimmedQuery ? `/api/users/search?q=${encodeURIComponent(trimmedQuery)}` : null,
    fetcher
  );

  const dmTargets: SendTarget[] = useMemo(
    () =>
      (dmList || []).map((c: any) => ({
        key: `dm:${c.partner.id}`,
        kind: "dm" as const,
        targetId: c.partner.id,
        label: c.partner.displayName,
        sub: `@${c.partner.username}`,
        avatarLabel: c.partner.displayName,
        avatarUrl: c.partner.avatarUrl,
      })),
    [dmList]
  );

  const knownPartnerIds = useMemo(() => new Set(dmTargets.map((t) => t.targetId)), [dmTargets]);

  const searchTargets: SendTarget[] = useMemo(
    () =>
      (searchResults || [])
        .filter((u: any) => u.id !== meId && !knownPartnerIds.has(u.id))
        .map((u: any) => ({
          key: `dm:${u.id}`,
          kind: "dm" as const,
          targetId: u.id,
          label: u.displayName,
          sub: `@${u.username}`,
          avatarLabel: u.displayName,
          avatarUrl: u.avatarUrl,
        })),
    [searchResults, knownPartnerIds, meId]
  );

  const groupTargets: SendTarget[] = useMemo(
    () =>
      (groupList || []).map((g: any) => {
        const groupName = g.name || g.members?.map((m: any) => m.user.displayName).join(", ") || "グループDM";
        return {
          key: `group:${g.id}`,
          kind: "group" as const,
          targetId: g.id,
          label: groupName,
          sub: `${g.members?.length || 0}人`,
          avatarLabel: groupName,
          avatarUrl: g.iconUrl,
        };
      }),
    [groupList]
  );

  const channelTargets: SendTarget[] = useMemo(() => {
    const list: SendTarget[] = [];
    for (const server of serverList || []) {
      for (const ch of server.channels || []) {
        if (ch.type !== "text") continue;
        list.push({
          key: `channel:${ch.id}`,
          kind: "channel" as const,
          targetId: ch.id,
          label: `#${ch.name}`,
          sub: server.name,
          avatarLabel: server.name,
          avatarUrl: server.iconUrl,
        });
      }
    }
    return list;
  }, [serverList]);

  const q = trimmedQuery.toLowerCase();
  const matches = (t: SendTarget) =>
    !q || t.label.toLowerCase().includes(q) || (t.sub || "").toLowerCase().includes(q);

  const filteredDm = [...dmTargets, ...searchTargets].filter(matches);
  const filteredGroups = groupTargets.filter(matches);
  const filteredChannels = channelTargets.filter(matches);
  const noResults =
    trimmedQuery && filteredDm.length === 0 && filteredGroups.length === 0 && filteredChannels.length === 0;

  const toggle = (t: SendTarget) => {
    setSelected((prev) => {
      const next = new Map(prev);
      if (next.has(t.key)) next.delete(t.key);
      else next.set(t.key, t);
      return next;
    });
  };

  const send = async () => {
    if (selected.size === 0 || sending) return;
    setSending(true);
    setFailCount(0);
    const content = comment.trim() ? `${comment.trim()}\n${postUrl}` : postUrl;

    const jobs = Array.from(selected.values()).map(async (t) => {
      if (t.kind === "dm") {
        const res = await fetch(`/api/dm/${t.targetId}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ content, images: [] }),
        });
        if (!res.ok) throw new Error("send failed");
        const msg = await res.json();
        getSocket().emit("dm:send", { from: meId, to: t.targetId, message: msg });
      } else if (t.kind === "group") {
        const res = await fetch(`/api/groups/${t.targetId}/messages`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ content, images: [] }),
        });
        if (!res.ok) throw new Error("send failed");
        const msg = await res.json();
        getSocket().emit("group:send", { conversationId: t.targetId, message: msg });
      } else {
        const res = await fetch(`/api/channels/${t.targetId}/messages`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ content, images: [] }),
        });
        if (!res.ok) throw new Error("send failed");
        const data = await res.json();
        const { _notif, ...msg } = data;
        getSocket().emit("channel:send", { channelId: t.targetId, message: msg });
      }
    });

    const results = await Promise.allSettled(jobs);
    const fails = results.filter((r) => r.status === "rejected").length;
    setSending(false);

    if (fails === 0) {
      setDone(true);
      window.setTimeout(onClose, 900);
    } else {
      setFailCount(fails);
    }
  };

  const Row = ({ t }: { t: SendTarget }) => {
    const isSelected = selected.has(t.key);
    return (
      <button
        type="button"
        onClick={() => toggle(t)}
        className={`w-full flex items-center gap-2.5 p-2 rounded-xl text-left transition-colors ${
          isSelected ? "bg-tertiary" : "hover:bg-tertiary/60"
        }`}
      >
        <Avatar src={t.avatarUrl} name={t.avatarLabel} size={34} />
        <div className="min-w-0 flex-1">
          <div className="text-sm font-semibold truncate flex items-center gap-1">
            {t.kind === "channel" && <Hash size={12} className="text-muted shrink-0" />}
            <span className="truncate">{t.label}</span>
          </div>
          {t.sub && <div className="text-xs text-muted truncate">{t.sub}</div>}
        </div>
        <span
          className={`shrink-0 w-5 h-5 rounded-full border flex items-center justify-center ${
            isSelected ? "bg-[var(--accent)] border-[var(--accent)] text-white" : "border-app"
          }`}
        >
          {isSelected && <Check size={13} />}
        </span>
      </button>
    );
  };

  return (
    <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50" onClick={onClose}>
      <div className="card w-full max-w-md modal-panel flex flex-col" style={{ maxHeight: "80vh" }} onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between mb-3 shrink-0">
          <h3 className="font-bold text-lg">
            {postAuthorName ? `${postAuthorName}さんの投稿を送信` : "投稿を送信"}
          </h3>
          <button onClick={onClose} className="text-muted hover:text-primary">
            <X size={18} />
          </button>
        </div>

        <div className="relative mb-3 shrink-0">
          <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted" />
          <input
            className="input pl-9"
            placeholder="友達・グループ・チャンネルを検索"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>

        <div className="flex-1 overflow-y-auto min-h-[160px] space-y-3 pr-0.5">
          {filteredDm.length > 0 && (
            <div>
              <div className="text-xs font-bold text-muted px-1 mb-1 uppercase tracking-wide">ダイレクトメッセージ</div>
              <div className="space-y-0.5">
                {filteredDm.map((t) => <Row key={t.key} t={t} />)}
              </div>
            </div>
          )}
          {filteredGroups.length > 0 && (
            <div>
              <div className="text-xs font-bold text-muted px-1 mb-1 uppercase tracking-wide">グループDM</div>
              <div className="space-y-0.5">
                {filteredGroups.map((t) => <Row key={t.key} t={t} />)}
              </div>
            </div>
          )}
          {filteredChannels.length > 0 && (
            <div>
              <div className="text-xs font-bold text-muted px-1 mb-1 uppercase tracking-wide">サーバーのチャンネル</div>
              <div className="space-y-0.5">
                {filteredChannels.map((t) => <Row key={t.key} t={t} />)}
              </div>
            </div>
          )}
          {noResults && (
            <div className="text-sm text-muted text-center py-6 flex flex-col items-center gap-2">
              <Users size={20} />
              一致する送信先が見つかりません
            </div>
          )}
        </div>

        <div className="mt-3 pt-3 border-t border-app shrink-0">
          {selected.size > 0 && (
            <div className="flex flex-wrap gap-1.5 mb-2">
              {Array.from(selected.values()).map((t) => (
                <span key={t.key} className="text-xs bg-tertiary px-2 py-1 rounded-full flex items-center gap-1">
                  {t.kind === "channel" ? `#${t.label.replace(/^#/, "")}` : t.label}
                  <button onClick={() => toggle(t)}>
                    <X size={11} />
                  </button>
                </span>
              ))}
            </div>
          )}
          <input
            className="input mb-2"
            placeholder="コメントを追加(任意)"
            value={comment}
            onChange={(e) => setComment(e.target.value)}
            maxLength={300}
          />
          {failCount > 0 && (
            <div className="text-xs text-red-400 mb-2">{failCount}件の送信に失敗しました。もう一度お試しください。</div>
          )}
          <button
            className="btn w-full flex items-center justify-center gap-2"
            onClick={send}
            disabled={selected.size === 0 || sending || done}
          >
            {done ? (
              <>
                <Check size={16} /> 送信しました
              </>
            ) : sending ? (
              "送信中..."
            ) : (
              <>
                <Send size={15} />
                {selected.size > 0 ? `${selected.size}件に送信` : "送信"}
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
