"use client";
import Link from "next/link";
import useSWR from "swr";
import { usePathname } from "next/navigation";
import { Home, Plus, Mail, Bell, Settings, Compass } from "lucide-react";
import { useState } from "react";
import { getUiModeSpec } from "@/lib/uiModeSpec";

const fetcher = (url: string) => fetch(url).then((r) => r.json());

export default function ServerRail({ uiMode = "hybrid" }: { uiMode?: string }) {
  const spec = getUiModeSpec(uiMode);
  const { data: servers, mutate } = useSWR("/api/servers", fetcher);
  // read-states からサーバーごとの未読/メンション件数を取得(DIscord式の赤丸数字)
  const { data: rs } = useSWR("/api/read-states", fetcher, { refreshInterval: 8000 });
  const pathname = usePathname();
  const [showCreate, setShowCreate] = useState(false);
  const [name, setName] = useState("");
  const [isPublic, setIsPublic] = useState(true);

  const createServer = async () => {
    if (!name.trim()) return;
    await fetch("/api/servers", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, isPublic }),
    });
    setName("");
    setIsPublic(true);
    setShowCreate(false);
    mutate();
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
    <aside className={`server-rail relative z-[45] ${inServer ? "flex" : "hidden md:flex"} ${inChannelDetail ? "hidden md:flex" : ""} w-[56px] md:w-[72px] bg-tertiary flex-col items-center overflow-y-auto shrink-0`}>
      <RailButton active={pathname === "/home" || pathname?.startsWith("/profile")} href="/home" icon={<Home size={22} />} title="ホーム" />
      <RailButton active={pathname?.startsWith("/dm")} href="/dm" icon={<Mail size={22} />} title="DM" />
      <RailButton active={pathname?.startsWith("/notifications")} href="/notifications" icon={<Bell size={22} />} title="通知" />
      <div className="server-rail-divider" />
      {servers?.map((s: any) => {
        const unread = serverUnread.get(s.id) || { count: 0, mentions: 0 };
        // Discord式: 新着があればサーバーアイコンを少し白くし、メンションがあれば赤丸に数字
        const hasUnread = unread.count > 0;
        const mentionCount = unread.mentions;
        const isActive = !!pathname?.startsWith(`/servers/${s.id}`);
        return (
          <div key={s.id} className={`server-rail-item relative group ${isActive ? "is-active" : ""} ${hasUnread && !isActive ? "is-unread" : ""}`}>
            <span className="server-rail-pill" />
            <Link href={`/servers/${s.id}`}
              className={`relative w-8 h-8 md:w-12 md:h-12 rounded-full flex items-center justify-center font-bold cursor-pointer transition-all text-[11px] md:text-base
                ${isActive ? "accent-bg text-white rounded-2xl"
                  : hasUnread
                    ? "bg-white/95 text-secondary hover:accent-bg hover:text-white hover:rounded-2xl"
                    : "bg-secondary text-primary hover:accent-bg hover:text-white hover:rounded-2xl"}`}
              title={s.name}>
              {s.iconUrl ? <img src={s.iconUrl} className="w-full h-full rounded-[inherit] object-cover" alt="" /> : s.name.slice(0, 2).toUpperCase()}
              {mentionCount > 0 && (
                <span className="absolute -top-1 -right-1 min-w-[18px] h-[18px] px-1 rounded-full bg-red-500 text-white text-[10px] flex items-center justify-center font-bold animate-scale-in">
                  {mentionCount > 99 ? "99+" : mentionCount}
                </span>
              )}
              {/* 新着だけ・メンションなしの場合は白い丸バッジ(数字なし) */}
              {mentionCount === 0 && hasUnread && (
                <span className="absolute -top-1 -right-1 w-3 h-3 rounded-full bg-white border border-app animate-scale-in" />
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

      {showCreate && (
        <div className="modal-overlay fixed inset-0 bg-black/60 flex items-center justify-center z-50" onClick={() => setShowCreate(false)}>
          <div className="modal-panel card w-96" onClick={(e) => e.stopPropagation()}>
            <h3 className="text-lg font-bold mb-3">新しいサーバーを作成</h3>
            <input className="input mb-3" placeholder="サーバー名" value={name} onChange={(e) => setName(e.target.value)} autoFocus />
            <label className="flex items-center gap-2 text-sm text-muted mb-3 cursor-pointer">
              <input type="checkbox" className="toggle-switch" checked={isPublic} onChange={(e) => setIsPublic(e.target.checked)} />
              公開サーバーにする(「サーバーを探す」に表示されます)
            </label>
            <div className="flex gap-2 justify-end">
              <button className="btn-ghost" onClick={() => setShowCreate(false)}>キャンセル</button>
              <button className="btn" onClick={createServer}>作成</button>
            </div>
          </div>
        </div>
      )}
    </aside>
  );
}

function RailButton({ href, icon, title, active }: any) {
  return (
    <div className={`server-rail-item ${active ? "is-active" : ""}`} data-tooltip={title}>
      <span className="server-rail-pill" />
      <Link href={href} title={title} aria-label={title}
        className={`w-8 h-8 md:w-12 md:h-12 rounded-full flex items-center justify-center transition-all rail-btn-icon
          ${active ? "accent-bg text-white rounded-2xl" : "bg-secondary text-muted hover:accent-bg hover:text-white hover:rounded-2xl"}`}>
        {icon}
      </Link>
    </div>
  );
}
