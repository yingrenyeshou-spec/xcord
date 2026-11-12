"use client";
import Link from "next/link";
import useSWR from "swr";
import { usePathname } from "next/navigation";
import { Home, Plus, Mail, Bell, Settings, Compass, ArrowUp, ArrowDown, FolderPlus, ListOrdered, Trash2, X } from "lucide-react";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { getUiModeSpec } from "@/lib/uiModeSpec";
import { getSocket } from "@/lib/socket";
import { useUnread, useNotificationCount } from "@/hooks/useUnread";
import CreateServerModal from "@/components/CreateServerModal";

const fetcher = (url: string) => fetch(url).then((r) => r.json());

export default function ServerRail({ uiMode = "hybrid" }: { uiMode?: string }) {
  const spec = getUiModeSpec(uiMode);
  const { data: servers, mutate } = useSWR("/api/servers", fetcher);
  const { data: folders, mutate: mutateFolders } = useSWR("/api/server-folders", fetcher);
  const [showOrder, setShowOrder] = useState(false);
  const [folderName, setFolderName] = useState("");
  const [orderError, setOrderError] = useState<string | null>(null);
  // read-states からサーバーごとの未読/メンション件数を取得(DIscord式の赤丸数字)
  // ソケット(unread:changed)で即時更新されるので、ポーリングは取りこぼし対策の保険として長めにする
  const { data: rs } = useSWR("/api/read-states", fetcher, { refreshInterval: 30000, revalidateOnFocus: true });
  const { unread: msgUnread } = useUnread();
  const notifCount = useNotificationCount();
  const pathname = usePathname();
  const router = useRouter();
  const [showCreate, setShowCreate] = useState(false);

  useEffect(() => {
    const socket = getSocket();
    const refresh = () => { void mutate(); };
    // キックされた・サーバーが削除された場合、そのサーバーを開いたままだとエラー画面になるので一覧へ戻す
    const onListChanged = (payload: any) => {
      void mutate();
      if ((payload?.action === "removed" || payload?.action === "deleted") && payload?.serverId
        && window.location.pathname.startsWith(`/servers/${payload.serverId}`)) {
        router.replace("/dm");
      }
    };
    socket.on("server:list-changed", onListChanged);
    socket.on("connect", refresh);
    if (socket.connected) refresh();
    return () => {
      socket.off("server:list-changed", onListChanged);
      socket.off("connect", refresh);
    };
  }, [mutate, router]);


  // サーバーID → { count, mentions } のマップ
  const serverUnread = new Map<string, { count: number; mentions: number }>();
  for (const s of rs?.servers || []) {
    serverUnread.set(s.serverId, { count: s.count || 0, mentions: s.mentions || 0 });
  }

  const inServer = !!pathname?.startsWith("/servers");
  // モバイルでチャンネル詳細(=/servers/[id]/channels/...)を開いている時は、
  // チャット本文の横幅を優先してサーバーレールを隠す。
  // ただしチャンネル一覧ドロワーを開いている間だけは CSS 側で再表示し、
  // Discord 風に「サーバー一覧 + チャンネル一覧」を同時に見せる。
  const inChannelDetail = !!pathname?.match(/^\/servers\/[^/]+\/channels\//);

  if (!spec.showServerRailAlways && !inServer) return null;

  const orderedServers: any[] = servers || [];
  // P2-4: フォルダごとにグループ化して表示する (未分類が先頭、その後にフォルダを
  // 作成順で)。並び順は API 側で position 昇順に揃えてある。
  const folderList: any[] = folders || [];
  const sections: { folderId: string | null; label: string | null; items: any[] }[] = [
    { folderId: null, label: null, items: orderedServers.filter((s: any) => !s.folderId) },
    ...folderList.map((f: any) => ({
      folderId: f.id,
      label: f.name,
      items: orderedServers.filter((s: any) => s.folderId === f.id),
    })),
  ].filter((sec) => sec.items.length > 0 || sec.folderId !== null);

  // P2-4: 並び替え (↑↓ボタンで隣と入れ替え)。ドラッグ&ドロップではなく
  // ボタン方式にした: レールは 56px 幅でドラッグ操作が誤爆しやすく、
  // タッチ環境での実装リスクが高いため。挙動は PATCH /api/servers/order と同じ。
  // 入れ替えは同じフォルダ内でのみ行う (レールはフォルダごとに表示されるため、
  // 別フォルダのサーバーと交換しても表示が変わらず「効かない」ように見える)。
  const moveServer = async (serverId: string, dir: -1 | 1) => {
    const group = sections.find((sec) => sec.items.some((s: any) => s.id === serverId));
    if (!group) return;
    const groupIds = group.items.map((s: any) => s.id);
    const i = groupIds.indexOf(serverId);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= groupIds.length) return;
    const next = orderedServers.map((s: any) => s.id);
    const a = next.indexOf(serverId);
    const b = next.indexOf(groupIds[j]);
    [next[a], next[b]] = [next[b], next[a]];
    setOrderError(null);
    await mutate(next.map((id) => orderedServers.find((s: any) => s.id === id)), false);
    const res = await fetch("/api/servers/order", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ order: next }),
    });
    if (!res.ok) {
      setOrderError("並び替えに失敗しました");
      await mutate();
    }
  };

  const assignFolder = async (serverId: string, folderId: string | null) => {
    setOrderError(null);
    const res = await fetch(`/api/servers/${serverId}/folder`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ folderId }),
    });
    if (!res.ok) setOrderError("フォルダの変更に失敗しました");
    await mutate();
    await mutateFolders();
  };

  const createFolder = async () => {
    const name = folderName.trim();
    if (!name) return;
    setOrderError(null);
    const res = await fetch("/api/server-folders", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name }),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      setOrderError(data.error || "フォルダの作成に失敗しました");
      return;
    }
    setFolderName("");
    await mutateFolders();
  };

  const deleteFolder = async (folderId: string, name: string) => {
    if (!confirm(`フォルダ「${name}」を削除しますか? 中のサーバーは未分類に戻ります。`)) return;
    const res = await fetch(`/api/server-folders/${folderId}`, { method: "DELETE" });
    if (!res.ok) setOrderError("フォルダの削除に失敗しました");
    await mutateFolders();
    await mutate();
  };

  const renderServerIcon = (s: any) => {
    const unread = serverUnread.get(s.id) || { count: 0, mentions: 0 };
    // Discord式: 新着は左側インジケーター、メンションは赤い数字バッジで表示
    const hasUnread = unread.count > 0;
    const mentionCount = unread.mentions;
    const isActive = !!pathname?.startsWith(`/servers/${s.id}`);
    return (
      <div key={s.id} className={`server-rail-item relative group ${isActive ? "is-active" : ""} ${hasUnread && !isActive ? "is-unread" : ""}`}>
        <span className="server-rail-pill" />
        <Link
          href={`/servers/${s.id}`}
          data-unread={hasUnread ? "true" : "false"}
          className={`relative w-8 h-8 md:w-12 md:h-12 rounded-full flex items-center justify-center font-bold cursor-pointer transition-all text-[11px] md:text-base ${isActive
            ? "accent-bg text-white rounded-2xl"
            : "bg-secondary text-primary hover:accent-bg hover:text-white hover:rounded-2xl"}`}
          title={s.name}
        >
          {s.iconUrl ? <img src={s.iconUrl} className="w-full h-full rounded-[inherit] object-cover" alt="" /> : s.name.slice(0, 2).toUpperCase()}
          {mentionCount > 0 && (
            <span className="absolute -top-1 -right-1 min-w-[18px] h-[18px] px-1 rounded-full bg-red-500 text-white text-[10px] flex items-center justify-center font-bold animate-scale-in">
              {mentionCount > 99 ? "99+" : mentionCount}
            </span>
          )}
        </Link>
      </div>
    );
  };

  return (
    <aside className={`server-rail relative z-[20] ${inServer ? "flex" : "hidden md:flex"} ${inChannelDetail ? "hidden md:flex" : ""} w-[56px] md:w-[72px] flex-col items-center overflow-y-auto shrink-0 no-scrollbar`}>
      <RailButton active={pathname === "/home" || pathname?.startsWith("/profile")} href="/home" icon={<Home size={22} />} title="ホーム" />
      <RailButton active={pathname?.startsWith("/dm") || pathname?.startsWith("/groups")} href="/dm" icon={<Mail size={22} />} title="DM" badge={msgUnread.messageTotal} />
      <RailButton active={pathname?.startsWith("/notifications")} href="/notifications" icon={<Bell size={22} />} title="通知" badge={notifCount} />
      <div className="server-rail-divider" />
      {sections.map((sec) => (
        <div key={sec.folderId ?? "none"} className="flex flex-col items-center w-full">
          {sec.label && (
            <div className="text-[10px] text-muted font-bold px-1 py-1 text-center leading-tight break-words w-full" title={sec.label}>
              {sec.label.length > 6 ? `${sec.label.slice(0, 6)}…` : sec.label}
            </div>
          )}
          {sec.items.map(renderServerIcon)}
          {sec.label && <div className="server-rail-divider" />}
        </div>
      ))}
      <button onClick={() => setShowCreate(true)}
        className="w-8 h-8 md:w-12 md:h-12 rounded-full bg-secondary hover:bg-green-600 hover:rounded-2xl transition-all flex items-center justify-center text-green-500 hover:text-white"
        title="サーバーを作成">
        <Plus className="w-4 h-4 md:w-[22px] md:h-[22px]" />
      </button>
      <RailButton active={pathname === "/servers/discover"} href="/servers/discover" icon={<Compass size={22} />} title="サーバーを探す" />
      <div className="mt-auto flex flex-col items-center w-full">
        <button
          onClick={() => setShowOrder((v) => !v)}
          className={`w-8 h-8 md:w-12 md:h-12 rounded-full flex items-center justify-center transition-all ${showOrder ? "accent-bg text-white rounded-2xl" : "bg-secondary text-muted hover:accent-bg hover:text-white hover:rounded-2xl"}`}
          title="サーバーの並べ替え・フォルダ"
          aria-label="サーバーの並べ替え・フォルダ"
        >
          <ListOrdered size={22} />
        </button>
        <RailButton active={pathname?.startsWith("/settings")} href="/settings" icon={<Settings size={22} />} title="設定" />
      </div>

      {/* P2-4: 並び替え・フォルダ編集パネル。レールが狭いためボタン方式の編集画面を
          別パネルで出す。フォルダへの割り当てはここでのみ行う。 */}
      {showOrder && (
        <div className="fixed left-[76px] top-0 bottom-0 z-50 w-[320px] max-w-[86vw] bg-secondary border-r border-app shadow-xl overflow-y-auto p-4">
          <div className="flex items-center justify-between mb-3">
            <h2 className="font-bold">サーバーの並べ替え・フォルダ</h2>
            <button onClick={() => setShowOrder(false)} className="text-muted hover:text-primary p-1" aria-label="閉じる"><X size={18} /></button>
          </div>
          {orderError && <div className="text-sm text-red-400 bg-red-500/10 border border-red-500/30 rounded-lg px-3 py-2 mb-3">{orderError}</div>}
          <p className="text-xs text-muted mb-3">↑↓ボタンで、同じフォルダ内での順番を変えられます。フォルダを選ぶと、そのフォルダにまとめて表示されます。</p>
          <div className="space-y-3">
            {sections.map((sec) => (
              <div key={sec.folderId ?? "none"}>
                <div className="text-xs font-bold text-muted px-1 pb-1.5">{sec.label ?? "未分類"}</div>
                <div className="space-y-2">
                  {sec.items.map((s: any, i: number) => (
                    <div key={s.id} className="flex items-center gap-2 bg-tertiary rounded-xl px-2 py-1.5">
                      <span className="w-8 h-8 rounded-lg accent-bg text-white flex items-center justify-center text-xs font-bold shrink-0 overflow-hidden">
                        {s.iconUrl ? <img src={s.iconUrl} className="w-full h-full object-cover" alt="" /> : s.name.slice(0, 2).toUpperCase()}
                      </span>
                      <span className="flex-1 min-w-0 text-sm font-medium truncate" title={s.name}>{s.name}</span>
                      <select
                        className="input !py-1 !px-2 text-xs w-[92px] shrink-0"
                        value={s.folderId || ""}
                        onChange={(e) => assignFolder(s.id, e.target.value || null)}
                        aria-label={`${s.name} のフォルダ`}
                      >
                        <option value="">未分類</option>
                        {folderList.map((f: any) => (
                          <option key={f.id} value={f.id}>{f.name}</option>
                        ))}
                      </select>
                      <span className="flex flex-col shrink-0">
                        <button onClick={() => moveServer(s.id, -1)} disabled={i === 0} className="text-muted hover:text-primary disabled:opacity-30 p-0.5" title="上に移動" aria-label="上に移動"><ArrowUp size={15} /></button>
                        <button onClick={() => moveServer(s.id, 1)} disabled={i === sec.items.length - 1} className="text-muted hover:text-primary disabled:opacity-30 p-0.5" title="下に移動" aria-label="下に移動"><ArrowDown size={15} /></button>
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            ))}
            {orderedServers.length === 0 && <div className="text-sm text-muted">参加中のサーバーがありません。</div>}
          </div>
          <div className="mt-4">
            <h3 className="font-bold text-sm mb-2">フォルダ</h3>
            <div className="flex gap-2 mb-2">
              <input className="input flex-1" placeholder="新しいフォルダ名" value={folderName} maxLength={30} onChange={(e) => setFolderName(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") createFolder(); }} />
              <button onClick={createFolder} disabled={!folderName.trim()} className="btn inline-flex items-center gap-1 disabled:opacity-50"><FolderPlus size={16} /> 作成</button>
            </div>
            <div className="space-y-1">
              {folderList.map((f: any) => (
                <div key={f.id} className="flex items-center gap-2 text-sm px-2 py-1.5 bg-tertiary rounded-xl">
                  <span className="flex-1 truncate">{f.name}</span>
                  <span className="text-xs text-muted">{f._count?.members ?? 0}件</span>
                  <button onClick={() => deleteFolder(f.id, f.name)} className="text-muted hover:text-red-400 p-1" title="フォルダを削除" aria-label="フォルダを削除"><Trash2 size={15} /></button>
                </div>
              ))}
              {folderList.length === 0 && <div className="text-sm text-muted">フォルダはまだありません。</div>}
            </div>
          </div>
        </div>
      )}

      {/* P1-8: サーバー作成は共通コンポーネントに集約 (アイコン・説明文付き)。 */}
      {showCreate && (
        <CreateServerModal
          onClose={() => setShowCreate(false)}
          onCreated={async (data) => {
            await mutate();
            if (data?.id) router.push(`/servers/${data.id}`);
          }}
        />
      )}
    </aside>
  );
}

function RailButton({ href, icon, title, active, badge = 0 }: any) {
  return (
    <div className={`server-rail-item relative ${active ? "is-active" : ""}`}>
      <span className="server-rail-pill" />
      <Link href={href} title={badge > 0 ? `${title}(未読 ${badge}件)` : title} aria-label={badge > 0 ? `${title} 未読${badge}件` : title}
        className={`relative w-8 h-8 md:w-12 md:h-12 rounded-full flex items-center justify-center transition-all rail-btn-icon
          ${active ? "accent-bg text-white rounded-2xl" : "bg-secondary text-muted hover:accent-bg hover:text-white hover:rounded-2xl"}`}>
        {icon}
        {badge > 0 && (
          <span className="absolute -top-1 -right-1 min-w-[18px] h-[18px] px-1 rounded-full bg-red-500 text-white text-[10px] flex items-center justify-center font-bold animate-scale-in">
            {badge > 99 ? "99+" : badge}
          </span>
        )}
      </Link>
    </div>
  );
}
