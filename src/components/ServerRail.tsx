"use client";
import Link from "next/link";
import useSWR from "swr";
import { usePathname } from "next/navigation";
import { Home, Plus, Mail, Bell, Settings, Compass } from "lucide-react";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { getUiModeSpec } from "@/lib/uiModeSpec";
import { getSocket } from "@/lib/socket";
import { useUnread, useNotificationCount } from "@/hooks/useUnread";

const fetcher = (url: string) => fetch(url).then((r) => r.json());

export default function ServerRail({ uiMode = "hybrid" }: { uiMode?: string }) {
  const spec = getUiModeSpec(uiMode);
  const { data: servers, mutate } = useSWR("/api/servers", fetcher);
  // read-states からサーバーごとの未読/メンション件数を取得(DIscord式の赤丸数字)
  // ソケット(unread:changed)で即時更新されるので、ポーリングは取りこぼし対策の保険として長めにする
  const { data: rs } = useSWR("/api/read-states", fetcher, { refreshInterval: 30000, revalidateOnFocus: true });
  const { unread: msgUnread } = useUnread();
  const notifCount = useNotificationCount();
  const pathname = usePathname();
  const router = useRouter();
  const [showCreate, setShowCreate] = useState(false);
  const [name, setName] = useState("");
  const [isPublic, setIsPublic] = useState(true);
  const [creating, setCreating] = useState(false);
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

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

  const createServer = async () => {
    if (!name.trim() || creating) return;
    setCreating(true);
    try {
      const res = await fetch("/api/servers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, isPublic }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "サーバーを作成できませんでした");
      setName(""); setIsPublic(true); setShowCreate(false);
      await mutate();
      if (data?.id) router.push(`/servers/${data.id}`);
    } catch (e) {
      window.alert(e instanceof Error ? e.message : "サーバーを作成できませんでした");
    } finally { setCreating(false); }
  };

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

  return (
    <aside className={`server-rail relative z-[20] ${inServer ? "flex" : "hidden md:flex"} ${inChannelDetail ? "hidden md:flex" : ""} w-[56px] md:w-[72px] flex-col items-center overflow-y-auto shrink-0 no-scrollbar`}>
      <RailButton active={pathname === "/home" || pathname?.startsWith("/profile")} href="/home" icon={<Home size={22} />} title="ホーム" />
      <RailButton active={pathname?.startsWith("/dm") || pathname?.startsWith("/groups")} href="/dm" icon={<Mail size={22} />} title="DM" badge={msgUnread.messageTotal} />
      <RailButton active={pathname?.startsWith("/notifications")} href="/notifications" icon={<Bell size={22} />} title="通知" badge={notifCount} />
      <div className="server-rail-divider" />
      {servers?.map((s: any) => {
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
      })}
      <button onClick={() => setShowCreate(true)}
        className="w-8 h-8 md:w-12 md:h-12 rounded-full bg-secondary hover:bg-green-600 hover:rounded-2xl transition-all flex items-center justify-center text-green-500 hover:text-white"
        title="サーバーを作成">
        <Plus className="w-4 h-4 md:w-[22px] md:h-[22px]" />
      </button>
      <RailButton active={pathname === "/servers/discover"} href="/servers/discover" icon={<Compass size={22} />} title="サーバーを探す" />
      <div className="mt-auto">
        <RailButton active={pathname?.startsWith("/settings")} href="/settings" icon={<Settings size={22} />} title="設定" />
      </div>

      {showCreate && mounted && createPortal(
        <div className="fixed inset-0 z-[1000] flex items-center justify-center bg-black/65 p-4" onMouseDown={() => setShowCreate(false)}>
          <div className="modal-panel card w-full max-w-md shadow-2xl" onMouseDown={(e) => e.stopPropagation()}>
            <div className="flex items-start justify-between gap-4 mb-5">
              <div><h3 className="text-xl font-bold">新しいサーバーを作成</h3><p className="text-sm text-muted mt-1">作成後、そのサーバーへ自動的に移動します。</p></div>
              <button className="btn-ghost px-2" onClick={() => setShowCreate(false)} aria-label="閉じる">×</button>
            </div>
            <label className="block text-sm text-muted mb-1">サーバー名</label>
            <input className="input mb-4" placeholder="サーバー名" value={name} onChange={(e) => setName(e.target.value.slice(0, 50))} autoFocus onKeyDown={(e) => { if (e.key === "Enter") createServer(); }} />
            <label className="flex items-start gap-3 text-sm text-muted mb-5 cursor-pointer rounded-xl border border-app p-3 hover:bg-tertiary/50">
              <input type="checkbox" className="toggle-switch mt-0.5" checked={isPublic} onChange={(e) => setIsPublic(e.target.checked)} />
              <span><span className="block text-primary font-medium">公開サーバー</span><span className="text-xs">「サーバーを探す」に表示され、他のユーザーが参加できます。</span></span>
            </label>
            <div className="flex gap-2 justify-end">
              <button className="btn-ghost" onClick={() => setShowCreate(false)} disabled={creating}>キャンセル</button>
              <button className="btn min-w-20" onClick={createServer} disabled={!name.trim() || creating}>{creating ? "作成中…" : "作成"}</button>
            </div>
          </div>
        </div>,
        document.body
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
