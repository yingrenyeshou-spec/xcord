"use client";
import { useState } from "react";
import useSWR from "swr";
import { X, Smile, Shield, Settings as SettingsIcon, Trash2, Plus, Globe, Lock, Users, Ban } from "lucide-react";
import { compressImage } from "@/lib/upload";
import { SERVER_PERMISSIONS } from "@/lib/permissions";
import Avatar from "./Avatar";

const fetcher = (url: string) => fetch(url).then((r) => r.json());

export default function ServerSettingsModal({ server, onClose, onSaved }: { server: any; onClose: () => void; onSaved?: () => void }) {
  const [tab, setTab] = useState<"general" | "emoji" | "roles" | "members">("general");

  return (
    <div className="modal-overlay fixed inset-0 bg-black/60 flex items-center justify-center z-50" onClick={onClose}>
      <div className="modal-panel card w-[520px] max-w-[95vw] max-h-[85vh] flex flex-col" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between mb-3">
          <h3 className="font-bold flex items-center gap-2"><SettingsIcon size={18} /> サーバー設定</h3>
          <button onClick={onClose} className="text-muted hover:text-primary"><X size={18} /></button>
        </div>
        <div className="flex gap-1 border-b border-app mb-3 flex-wrap">
          <TabBtn active={tab === "general"} onClick={() => setTab("general")} icon={<SettingsIcon size={14} />}>一般</TabBtn>
          <TabBtn active={tab === "emoji"} onClick={() => setTab("emoji")} icon={<Smile size={14} />}>絵文字</TabBtn>
          <TabBtn active={tab === "roles"} onClick={() => setTab("roles")} icon={<Shield size={14} />}>ロール</TabBtn>
          <TabBtn active={tab === "members"} onClick={() => setTab("members")} icon={<Users size={14} />}>メンバー/BAN</TabBtn>
        </div>
        <div className="overflow-y-auto flex-1 -mx-1 px-1">
          {tab === "general" && <GeneralTab server={server} onSaved={onSaved} />}
          {tab === "emoji" && <EmojiTab serverId={server.id} />}
          {tab === "roles" && <RolesTab server={server} onSaved={onSaved} />}
          {tab === "members" && <MembersTab server={server} onSaved={onSaved} />}
        </div>
      </div>
    </div>
  );
}

function TabBtn({ active, onClick, icon, children }: any) {
  return (
    <button onClick={onClick} className={`px-3 py-2 text-sm flex items-center gap-1.5 border-b-2 transition-colors
      ${active ? "border-[var(--accent)] text-primary" : "border-transparent text-muted hover:text-primary"}`}>
      {icon} {children}
    </button>
  );
}

function GeneralTab({ server, onSaved }: { server: any; onSaved?: () => void }) {
  const [name, setName] = useState(server.name || "");
  const [description, setDescription] = useState(server.description || "");
  const [iconUrl, setIconUrl] = useState(server.iconUrl || "");
  const [isPublic, setIsPublic] = useState(!!server.isPublic);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState("");

  const handleIcon = async (file: File) => {
    try {
      const url = await compressImage(file, 512, 0.9, "avatars");
      setIconUrl(url);
    } catch {
      setMsg("画像のアップロードに失敗しました");
    }
  };

  const save = async () => {
    setSaving(true);
    setMsg("");
    try {
      const res = await fetch(`/api/servers/${server.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, description, iconUrl, isPublic }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "保存に失敗しました");
      setMsg("保存しました");
      onSaved?.();
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "保存に失敗しました");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-3">
        <div className="w-16 h-16 rounded-2xl accent-bg flex items-center justify-center text-white text-xl font-bold overflow-hidden shrink-0">
          {iconUrl ? <img src={iconUrl} className="w-full h-full object-cover" alt="" /> : name.slice(0, 2).toUpperCase()}
        </div>
        <input type="file" accept="image/*" className="text-sm" onChange={(e) => e.target.files?.[0] && handleIcon(e.target.files[0])} />
      </div>
      <div>
        <label className="text-sm text-muted">サーバー名</label>
        <input className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={50} />
      </div>
      <div>
        <label className="text-sm text-muted">説明</label>
        <textarea className="input min-h-[70px]" value={description} onChange={(e) => setDescription(e.target.value)} maxLength={200} />
      </div>
      <div className="flex items-center justify-between gap-3 pt-1">
        <div className="min-w-0">
          <div className="text-sm font-medium flex items-center gap-1">
            {isPublic ? <Globe size={14} /> : <Lock size={14} />} {isPublic ? "公開サーバー" : "非公開サーバー"}
          </div>
          <div className="text-xs text-muted">「サーバーを探す」に表示するかどうか</div>
        </div>
        <button type="button" role="switch" aria-checked={isPublic} onClick={() => setIsPublic(!isPublic)}
          className={`w-11 h-6 rounded-full relative transition-colors shrink-0 ${isPublic ? "accent-bg" : "bg-tertiary"}`}>
          <span className={`absolute top-0.5 left-0.5 w-5 h-5 bg-white rounded-full transition-transform ${isPublic ? "translate-x-5" : ""}`} />
        </button>
      </div>
      {msg && <div className="text-sm text-muted">{msg}</div>}
      <button className="btn" onClick={save} disabled={saving}>{saving ? "保存中..." : "保存"}</button>
    </div>
  );
}

function EmojiTab({ serverId }: { serverId: string }) {
  const { data: emojis, mutate } = useSWR(`/api/servers/${serverId}/emojis`, fetcher);
  const [name, setName] = useState("");
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState("");
  const count = emojis?.length ?? 0;

  const handleFile = async (file: File) => {
    if (!name.trim()) { setError("先に絵文字名を入力してください(英数字と_のみ)"); return; }
    setUploading(true);
    setError("");
    try {
      const imageUrl = await compressImage(file, 128, 0.9, "emojis");
      const res = await fetch(`/api/servers/${serverId}/emojis`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: name.trim(), imageUrl }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "追加に失敗しました");
      setName("");
      mutate();
    } catch (e) {
      setError(e instanceof Error ? e.message : "追加に失敗しました");
    } finally {
      setUploading(false);
    }
  };

  const remove = async (emojiId: string) => {
    if (!confirm("この絵文字を削除しますか?")) return;
    const res = await fetch(`/api/servers/${serverId}/emojis/${emojiId}`, { method: "DELETE" });
    if (res.ok) mutate();
  };

  return (
    <div className="space-y-3">
      <div className="text-xs text-muted">{count}/30 個使用中</div>
      <div className="grid grid-cols-6 gap-2">
        {emojis?.map((e: any) => (
          <div key={e.id} className="relative group">
            <div className="w-full aspect-square rounded-lg bg-tertiary flex items-center justify-center overflow-hidden" title={`:${e.name}:`}>
              <img src={e.imageUrl} className="w-8 h-8 object-contain" alt={e.name} />
            </div>
            <button onClick={() => remove(e.id)}
              className="absolute -top-1.5 -right-1.5 bg-red-500 rounded-full p-0.5 text-white opacity-0 group-hover:opacity-100 transition-opacity">
              <Trash2 size={10} />
            </button>
            <div className="text-[10px] text-muted text-center truncate mt-0.5">:{e.name}:</div>
          </div>
        ))}
      </div>
      {count < 30 ? (
        <div className="border-t border-app pt-3 space-y-2">
          <input className="input" placeholder="絵文字名 (例: mywave)" value={name}
            onChange={(e) => setName(e.target.value.replace(/[^a-zA-Z0-9_]/g, ""))} maxLength={20} />
          <input type="file" accept="image/*" disabled={uploading}
            onChange={(e) => e.target.files?.[0] && handleFile(e.target.files[0])} className="text-sm" />
          {uploading && <div className="text-xs text-muted">アップロード中...</div>}
          {error && <div className="text-xs text-red-400">{error}</div>}
        </div>
      ) : (
        <div className="text-xs text-muted border-t border-app pt-3">上限に達しています。追加するには既存の絵文字を削除してください。</div>
      )}
    </div>
  );
}

function RolesTab({ server, onSaved }: { server: any; onSaved?: () => void }) {
  const { data: roles, mutate } = useSWR(`/api/servers/${server.id}/roles`, fetcher, { fallbackData: server.roles });
  const [editing, setEditing] = useState<any | null>(null);
  const [creating, setCreating] = useState(false);

  const del = async (roleId: string) => {
    if (!confirm("このロールを削除しますか?")) return;
    const res = await fetch(`/api/servers/${server.id}/roles/${roleId}`, { method: "DELETE" });
    if (res.ok) { mutate(); onSaved?.(); }
  };

  if (editing || creating) {
    return (
      <RoleEditor
        serverId={server.id}
        role={editing}
        onCancel={() => { setEditing(null); setCreating(false); }}
        onSaved={() => { setEditing(null); setCreating(false); mutate(); onSaved?.(); }}
      />
    );
  }

  return (
    <div className="space-y-3">
      <button className="btn-ghost border border-app text-sm flex items-center gap-1" onClick={() => setCreating(true)}>
        <Plus size={14} /> ロールを作成
      </button>
      <div className="space-y-1.5">
        {roles?.length === 0 && <div className="text-sm text-muted">まだロールがありません</div>}
        {roles?.map((r: any) => (
          <div key={r.id} className="flex items-center justify-between gap-2 p-2 rounded-lg bg-tertiary/40">
            <div className="flex items-center gap-2 min-w-0">
              <span className="w-3 h-3 rounded-full shrink-0" style={{ background: r.color || "#99AAB5" }} />
              <span className="truncate font-medium" style={{ color: r.color || undefined }}>{r.name}</span>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button onClick={() => setEditing(r)} className="text-xs text-muted hover:text-primary">編集</button>
              <button onClick={() => del(r.id)} className="text-muted hover:text-red-400"><Trash2 size={14} /></button>
            </div>
          </div>
        ))}
      </div>
      {roles?.length > 0 && (
        <div className="border-t border-app pt-3">
          <div className="text-xs text-muted mb-2 uppercase">メンバーへの割り当て</div>
          <MemberRoleAssign server={server} roles={roles} onChanged={() => { mutate(); onSaved?.(); }} />
        </div>
      )}
    </div>
  );
}

function RoleEditor({ serverId, role, onCancel, onSaved }: { serverId: string; role: any | null; onCancel: () => void; onSaved: () => void }) {
  const [name, setName] = useState(role?.name || "");
  const [color, setColor] = useState(role?.color || "#5865F2");
  const [permissions, setPermissions] = useState<string[]>(role?.permissions || []);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const togglePerm = (id: string) => {
    setPermissions((prev) => (prev.includes(id) ? prev.filter((p) => p !== id) : [...prev, id]));
  };

  const save = async () => {
    if (!name.trim()) { setError("ロール名は必須です"); return; }
    setSaving(true);
    setError("");
    try {
      const url = role ? `/api/servers/${serverId}/roles/${role.id}` : `/api/servers/${serverId}/roles`;
      const res = await fetch(url, {
        method: role ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, color, permissions }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "保存に失敗しました");
      onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : "保存に失敗しました");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-3">
      <div>
        <label className="text-sm text-muted">ロール名</label>
        <input className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={30} />
      </div>
      <div>
        <label className="text-sm text-muted">名前の色</label>
        <div className="flex items-center gap-2 mt-1">
          <input type="color" value={color} onChange={(e) => setColor(e.target.value)} className="w-10 h-10 rounded cursor-pointer" />
          <input className="input flex-1" value={color} onChange={(e) => setColor(e.target.value)} />
        </div>
      </div>
      <div>
        <label className="text-sm text-muted">権限</label>
        <div className="space-y-1.5 mt-1">
          {SERVER_PERMISSIONS.map((p) => (
            <label key={p.id} className="flex items-center gap-2 text-sm cursor-pointer">
              <input type="checkbox" checked={permissions.includes(p.id)} onChange={() => togglePerm(p.id)} />
              {p.label}
            </label>
          ))}
        </div>
      </div>
      {error && <div className="text-sm text-red-400">{error}</div>}
      <div className="flex gap-2 justify-end">
        <button className="btn-ghost" onClick={onCancel}>キャンセル</button>
        <button className="btn" onClick={save} disabled={saving}>{saving ? "保存中..." : "保存"}</button>
      </div>
    </div>
  );
}

function MembersTab({ server, onSaved }: { server: any; onSaved?: () => void }) {
  const [subTab, setSubTab] = useState<"members" | "bans">("members");
  const { data: bans, mutate: mutateBans } = useSWR(`/api/servers/${server.id}/bans`, fetcher);
  const [banTarget, setBanTarget] = useState<any | null>(null);

  const kick = async (memberId: string) => {
    if (!confirm("このメンバーをキックしますか?(再参加は可能です)")) return;
    const res = await fetch(`/api/servers/${server.id}/members/${memberId}`, { method: "DELETE" });
    if (res.ok) onSaved?.();
  };

  const unban = async (banId: string) => {
    const res = await fetch(`/api/servers/${server.id}/bans/${banId}`, { method: "DELETE" });
    if (res.ok) mutateBans();
  };

  return (
    <div className="space-y-3">
      <div className="flex gap-2 text-sm">
        <button onClick={() => setSubTab("members")} className={`px-2 py-1 rounded ${subTab === "members" ? "accent-bg text-white" : "text-muted hover:bg-tertiary"}`}>メンバー</button>
        <button onClick={() => setSubTab("bans")} className={`px-2 py-1 rounded ${subTab === "bans" ? "accent-bg text-white" : "text-muted hover:bg-tertiary"}`}>BAN一覧</button>
      </div>

      {subTab === "members" && (
        <div className="space-y-1.5 max-h-72 overflow-y-auto">
          {server.members?.map((m: any) => (
            <div key={m.id} className="flex items-center justify-between gap-2 p-1.5 rounded hover:bg-tertiary/40">
              <div className="flex items-center gap-2 min-w-0">
                <Avatar src={m.user.avatarUrl} name={m.user.displayName} size={28} />
                <span className="truncate text-sm">{m.user.displayName}</span>
              </div>
              {m.userId !== server.ownerId && (
                <div className="flex items-center gap-2 shrink-0">
                  <button onClick={() => kick(m.id)} className="text-xs text-muted hover:text-yellow-400">キック</button>
                  <button onClick={() => setBanTarget(m)} className="text-xs text-muted hover:text-red-400 flex items-center gap-1"><Ban size={12} /> BAN</button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {subTab === "bans" && (
        <div className="space-y-1.5 max-h-72 overflow-y-auto">
          {bans?.length === 0 && <div className="text-sm text-muted">BANされたユーザーはいません</div>}
          {bans?.map((b: any) => (
            <div key={b.id} className="flex items-center justify-between gap-2 p-1.5 rounded bg-tertiary/40">
              <div className="min-w-0">
                <div className="text-sm truncate">{b.user.displayName}</div>
                {b.reason && <div className="text-xs text-muted truncate">理由: {b.reason}</div>}
              </div>
              <button onClick={() => unban(b.id)} className="text-xs text-muted hover:text-primary shrink-0">解除</button>
            </div>
          ))}
        </div>
      )}

      {banTarget && (
        <BanConfirmModal
          member={banTarget}
          onCancel={() => setBanTarget(null)}
          onConfirm={async (reason) => {
            const res = await fetch(`/api/servers/${server.id}/bans`, {
              method: "POST", headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ memberId: banTarget.id, reason }),
            });
            if (res.ok) { setBanTarget(null); mutateBans(); onSaved?.(); }
          }}
        />
      )}
    </div>
  );
}

function BanConfirmModal({ member, onCancel, onConfirm }: { member: any; onCancel: () => void; onConfirm: (reason: string) => void }) {
  const [reason, setReason] = useState("");
  return (
    <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-[60]" onClick={onCancel}>
      <div className="card w-80" onClick={(e) => e.stopPropagation()}>
        <h4 className="font-bold mb-2">{member.user.displayName} さんをBANしますか?</h4>
        <p className="text-xs text-muted mb-2">再参加・招待リンクの利用ができなくなります。</p>
        <input className="input mb-3" placeholder="理由(任意)" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} />
        <div className="flex gap-2 justify-end">
          <button className="btn-ghost" onClick={onCancel}>キャンセル</button>
          <button className="btn bg-red-500 hover:bg-red-600" onClick={() => onConfirm(reason)}>BANする</button>
        </div>
      </div>
    </div>
  );
}
function MemberRoleAssign({ server, roles, onChanged }: { server: any; roles: any[]; onChanged: () => void }) {
  const toggle = async (memberId: string, roleId: string, has: boolean) => {
    if (has) {
      await fetch(`/api/servers/${server.id}/members/${memberId}/roles?roleId=${roleId}`, { method: "DELETE" });
    } else {
      await fetch(`/api/servers/${server.id}/members/${memberId}/roles`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ roleId }),
      });
    }
    onChanged();
  };

  return (
    <div className="space-y-2 max-h-56 overflow-y-auto">
      {server.members?.map((m: any) => {
        const memberRoleIds = new Set((m.roles || []).map((r: any) => r.id));
        return (
          <div key={m.id} className="flex items-center justify-between gap-2 text-sm">
            <span className="truncate">{m.user.displayName}</span>
            <div className="flex gap-1 flex-wrap justify-end">
              {roles.map((r) => {
                const has = memberRoleIds.has(r.id);
                return (
                  <button key={r.id} onClick={() => toggle(m.id, r.id, has)}
                    className={`text-[11px] px-2 py-0.5 rounded-full border transition-colors ${has ? "border-transparent text-white" : "border-app text-muted hover:bg-tertiary"}`}
                    style={has ? { background: r.color || "#5865F2" } : undefined}>
                    {r.name}
                  </button>
                );
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
}
