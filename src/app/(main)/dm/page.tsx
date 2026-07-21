"use client";
import { useEffect, useState } from "react";
import useSWR from "swr";
import Link from "next/link";
import { Users, Plus, X } from "lucide-react";
import { formatClockTime } from "@/lib/utils";
import Avatar from "@/components/Avatar";

const fetcher = (url: string) => fetch(url).then((r) => r.json());

export default function DMListPage() {
  const { data, mutate } = useSWR("/api/dm", fetcher, { refreshInterval: 10000 });
  const { data: groups, mutate: mutateGroups } = useSWR("/api/groups", fetcher, { refreshInterval: 10000 });
  const [q, setQ] = useState("");
  const { data: users } = useSWR(q ? `/api/users/search?q=${encodeURIComponent(q)}` : null, fetcher);
  const [showNewGroup, setShowNewGroup] = useState(false);

  useEffect(() => {
    const handler = () => { mutate(); mutateGroups(); };
    window.addEventListener("app:notification", handler);
    return () => window.removeEventListener("app:notification", handler);
  }, [mutate, mutateGroups]);

  return (
    <div className="flex-1 flex overflow-hidden">
      <div className="w-80 border-r border-app overflow-y-auto">
        <header className="p-3 font-bold text-lg border-b border-app flex items-center justify-between">
          ダイレクトメッセージ
          <button onClick={() => setShowNewGroup(true)} className="text-muted hover:text-primary" title="グループDMを作成">
            <Plus size={18} />
          </button>
        </header>
        <div className="p-3 border-b border-app">
          <input className="input" placeholder="ユーザーを検索して新規DM" value={q} onChange={(e) => setQ(e.target.value)} />
          {q && users?.length > 0 && (
            <div className="mt-2 space-y-1 max-h-40 overflow-y-auto">
              {users.map((u: any) => (
                <Link key={u.id} href={`/dm/${u.id}`} className="flex items-center gap-2 p-2 rounded hover:bg-tertiary">
                  <Avatar src={u.avatarUrl} name={u.displayName} size={32} />
                  <div className="text-sm">
                    <div>{u.displayName}</div>
                    <div className="text-muted text-xs">@{u.username}</div>
                  </div>
                </Link>
              ))}
            </div>
          )}
        </div>
        <div>
          {groups?.map((g: any) => {
            const groupName = g.name || g.members?.map((m: any) => m.user.displayName).join(", ");
            return (
              <Link key={g.id} href={`/groups/${g.id}`} className="flex items-center gap-3 p-3 hover:bg-secondary border-b border-app">
                {g.iconUrl ? (
                  <Avatar src={g.iconUrl} name={groupName} size={40} className="shrink-0" />
                ) : (
                  <div className="w-10 h-10 rounded-full accent-bg flex items-center justify-center text-white shrink-0">
                    <Users size={18} />
                  </div>
                )}
                <div className="flex-1 min-w-0">
                  <div className="font-medium truncate">{groupName}</div>
                  <div className="text-sm text-muted truncate">{g.messages?.[0]?.content || "グループDM"}</div>
                </div>
                <div className="text-xs text-muted shrink-0 flex items-center gap-1">
                  <Users size={11} /> {g.members?.length || 0}
                </div>
              </Link>
            );
          })}
          {data?.length === 0 && groups?.length === 0 && <div className="p-4 text-muted text-sm">会話履歴はありません</div>}
          {data?.map((c: any) => (
            <Link key={c.partner.id} href={`/dm/${c.partner.id}`}
              className="flex items-center gap-3 p-3 hover:bg-secondary border-b border-app">
              <Avatar src={c.partner.avatarUrl} name={c.partner.displayName} size={40} />
              <div className="flex-1 min-w-0">
                <div className="flex justify-between">
                  <span className="font-medium truncate">{c.partner.displayName}</span>
                  <span className="text-xs text-muted" title={formatClockTime(c.lastMessage.createdAt, true)}>{formatClockTime(c.lastMessage.createdAt)}</span>
                </div>
                <div className="text-sm text-muted truncate">{c.lastMessage.content}</div>
              </div>
              {c.unreadCount > 0 && <span className="bg-red-500 text-white text-xs px-1.5 py-0.5 rounded-full">{c.unreadCount}</span>}
            </Link>
          ))}
        </div>
      </div>
      <div className="flex-1 flex items-center justify-center text-muted">
        左のリストから会話を選んでください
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
      method: "POST", headers: { "Content-Type": "application/json" },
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
      <div className="card w-96" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between mb-3">
          <h3 className="font-bold">グループDMを作成</h3>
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
          <div className="space-y-1 max-h-40 overflow-y-auto mb-2">
            {users.map((u: any) => (
              <button key={u.id} onClick={() => toggle(u)}
                className={`w-full flex items-center gap-2 p-2 rounded text-left ${selected.some((s) => s.id === u.id) ? "bg-tertiary" : "hover:bg-tertiary/60"}`}>
                <Avatar src={u.avatarUrl} name={u.displayName} size={28} />
                <div className="text-sm">
                  <div>{u.displayName}</div>
                  <div className="text-muted text-xs">@{u.username}</div>
                </div>
              </button>
            ))}
          </div>
        )}
        <div className="flex gap-2 justify-end">
          <button className="btn-ghost" onClick={onClose}>キャンセル</button>
          <button className="btn" onClick={create} disabled={selected.length < 2 || creating}>
            {creating ? "作成中..." : "作成"}
          </button>
        </div>
      </div>
    </div>
  );
}
