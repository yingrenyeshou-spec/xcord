"use client";
import { useEffect, useMemo, useState } from "react";
import useSWR from "swr";
import Link from "next/link";
import { Users, Plus, X, Search, MessageSquareText, Sparkles } from "lucide-react";
import { timeAgo } from "@/lib/utils";
import Avatar from "@/components/Avatar";
import { usePresenceStatus } from "@/hooks/usePresenceStatus";

const fetcher = (url: string) => fetch(url).then((r) => r.json());

export default function DMListPage() {
  const { data, mutate } = useSWR("/api/dm", fetcher, { refreshInterval: 10000 });
  const { data: groups, mutate: mutateGroups } = useSWR("/api/groups", fetcher, { refreshInterval: 10000 });
  const [q, setQ] = useState("");
  const { data: users } = useSWR(q ? `/api/users/search?q=${encodeURIComponent(q)}` : null, fetcher);
  const [showNewGroup, setShowNewGroup] = useState(false);

  useEffect(() => {
    const handler = () => {
      mutate();
      mutateGroups();
    };
    window.addEventListener("app:notification", handler);
    return () => window.removeEventListener("app:notification", handler);
  }, [mutate, mutateGroups]);

  const partnerIds = useMemo(() => (data || []).map((c: any) => c.partner.id), [data]);
  const presence = usePresenceStatus(partnerIds);

  return (
    <div className="flex-1 flex overflow-hidden discord-dm-shell">
      <aside className="discord-dm-sidebar w-[320px] shrink-0 border-r border-app overflow-y-auto">
        <div className="discord-dm-sidebar-top">
          <div className="discord-dm-search-wrap">
            <Search size={16} className="text-muted shrink-0" />
            <input
              className="discord-dm-search"
              placeholder="会話を検索または新規DM"
              value={q}
              onChange={(e) => setQ(e.target.value)}
            />
            <button onClick={() => setShowNewGroup(true)} className="discord-dm-top-action" title="グループDMを作成">
              <Plus size={16} />
            </button>
          </div>
          {q && users?.length > 0 && (
            <div className="discord-dm-search-results">
              {users.map((u: any) => (
                <Link key={u.id} href={`/dm/${u.id}`} className="discord-dm-search-user">
                  <Avatar src={u.avatarUrl} name={u.displayName} size={34} />
                  <div className="min-w-0">
                    <div className="font-semibold truncate">{u.displayName}</div>
                    <div className="text-xs text-muted truncate">@{u.username}</div>
                  </div>
                </Link>
              ))}
            </div>
          )}
        </div>

        <div className="px-2 py-2">
          <Link href="/friends" className="discord-dm-home-item is-active">
            <div className="discord-dm-home-icon"><MessageSquareText size={18} /></div>
            <div className="min-w-0 flex-1">
              <div className="font-semibold truncate">フレンド</div>
              <div className="text-xs text-muted truncate">DiscordホームみたいにDMを管理</div>
            </div>
          </Link>
        </div>

        <section className="discord-dm-section">
          <div className="discord-dm-section-title">グループメッセージ</div>
          {groups?.length ? (
            groups.map((g: any) => {
              const groupName = g.name || g.members?.map((m: any) => m.user.displayName).join(", ");
              const preview = g.messages?.[0]?.content || "グループDM";
              return (
                <Link key={g.id} href={`/groups/${g.id}`} className="discord-dm-item">
                  {g.iconUrl ? (
                    <Avatar src={g.iconUrl} name={groupName} size={40} className="shrink-0" />
                  ) : (
                    <div className="discord-dm-group-fallback">
                      <Users size={18} />
                    </div>
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold truncate">{groupName}</span>
                      <span className="text-[11px] text-muted shrink-0">{g.members?.length || 0}人</span>
                    </div>
                    <div className="text-sm text-muted truncate">{preview}</div>
                  </div>
                </Link>
              );
            })
          ) : (
            <div className="discord-dm-empty-row">まだグループDMはありません</div>
          )}
        </section>

        <section className="discord-dm-section">
          <div className="discord-dm-section-title">ダイレクトメッセージ</div>
          {data?.length ? (
            data.map((c: any) => {
              const state = presence[c.partner.id];
              return (
                <Link key={c.partner.id} href={`/dm/${c.partner.id}`} className="discord-dm-item">
                  <div className="relative shrink-0">
                    <Avatar src={c.partner.avatarUrl} name={c.partner.displayName} size={40} />
                    <span className={`presence-dot ${state?.online ? state?.status || "online" : ""}`} />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold truncate">{c.partner.displayName}</span>
                      <span className="text-[11px] text-muted shrink-0" title={new Date(c.lastMessage.createdAt).toLocaleString("ja-JP")}>{timeAgo(c.lastMessage.createdAt)}</span>
                    </div>
                    <div className="text-sm text-muted truncate">
                      {c.lastMessage.content || (c.lastMessage.images?.length ? "画像を送信しました" : "メッセージ")}
                    </div>
                  </div>
                  {c.unreadCount > 0 && <span className="discord-dm-unread">{c.unreadCount > 99 ? "99+" : c.unreadCount}</span>}
                </Link>
              );
            })
          ) : (
            <div className="discord-dm-empty-row">会話履歴はまだありません</div>
          )}
        </section>
      </aside>

      <div className="flex-1 min-w-0 flex items-center justify-center overflow-y-auto discord-dm-stage">
        <div className="discord-dm-empty-card">
          <div className="discord-dm-empty-badge"><Sparkles size={16} /> Discordモード</div>
          <h1 className="discord-dm-empty-title">友達やサーバーメンバーとすぐ会話</h1>
          <p className="discord-dm-empty-copy">
            左の一覧から既存のDMを開くか、上の検索から新しい会話を始められます。グループDM、画像送信、返信、既読、通話はそのまま使えます。
          </p>
          <div className="discord-dm-empty-grid">
            <div className="discord-dm-feature-card">
              <div className="discord-dm-feature-title">DM</div>
              <div className="discord-dm-feature-copy">返信・編集・削除・リアクション・既読をDiscordっぽい面に整理。</div>
            </div>
            <div className="discord-dm-feature-card">
              <div className="discord-dm-feature-title">グループDM</div>
              <div className="discord-dm-feature-copy">右上の＋から複数人DMを即作成。既存機能は削らずそのまま残しています。</div>
            </div>
          </div>
        </div>
      </div>

      {showNewGroup && <NewGroupModal onClose={() => setShowNewGroup(false)} onCreated={() => mutateGroups()} />}
    </div>
  );
}

function NewGroupModal({ onClose, onCreated }: { onClose: () => void; onCreated: () => void }) {
  const [q, setQ] = useState("");
  const { data: users } = useSWR(q ? `/api/users/search?q=${encodeURIComponent(q)}` : null, fetcher);
  const [selected, setSelected] = useState<any[]>([]);
  const [name, setName] = useState("");
  const [creating, setCreating] = useState(false);

  const toggle = (u: any) => {
    setSelected((prev) => (prev.some((s) => s.id === u.id) ? prev.filter((s) => s.id !== u.id) : [...prev, u]));
  };

  const create = async () => {
    if (selected.length < 2) return;
    setCreating(true);
    const res = await fetch("/api/groups", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: name.trim() || undefined, memberIds: selected.map((s) => s.id) }),
    });
    const data = await res.json();
    setCreating(false);
    if (res.ok) {
      onCreated();
      onClose();
      window.location.href = `/groups/${data.id}`;
    }
  };

  return (
    <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50" onClick={onClose}>
      <div className="card w-[420px] max-w-[92vw]" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between mb-3">
          <h3 className="font-bold text-lg">グループDMを作成</h3>
          <button onClick={onClose} className="text-muted hover:text-primary"><X size={18} /></button>
        </div>
        <input className="input mb-2" placeholder="グループ名(任意)" value={name} onChange={(e) => setName(e.target.value)} maxLength={50} />
        {selected.length > 0 && (
          <div className="flex flex-wrap gap-1.5 mb-2">
            {selected.map((s) => (
              <span key={s.id} className="text-xs bg-tertiary px-2 py-1 rounded-full flex items-center gap-1">
                {s.displayName}
                <button onClick={() => toggle(s)}><X size={11} /></button>
              </span>
            ))}
          </div>
        )}
        <input className="input mb-2" placeholder="参加させたいユーザーを検索(2人以上)" value={q} onChange={(e) => setQ(e.target.value)} />
        {q && users?.length > 0 && (
          <div className="space-y-1 max-h-48 overflow-y-auto mb-2">
            {users.map((u: any) => (
              <button
                key={u.id}
                onClick={() => toggle(u)}
                className={`w-full flex items-center gap-2 p-2 rounded text-left ${selected.some((s) => s.id === u.id) ? "bg-tertiary" : "hover:bg-tertiary/60"}`}
              >
                <Avatar src={u.avatarUrl} name={u.displayName} size={28} />
                <div className="text-sm min-w-0">
                  <div className="truncate">{u.displayName}</div>
                  <div className="text-muted text-xs truncate">@{u.username}</div>
                </div>
              </button>
            ))}
          </div>
        )}
        <div className="flex gap-2 justify-end mt-3">
          <button className="btn-ghost" onClick={onClose}>キャンセル</button>
          <button className="btn" onClick={create} disabled={selected.length < 2 || creating}>
            {creating ? "作成中..." : "作成"}
          </button>
        </div>
      </div>
    </div>
  );
}
