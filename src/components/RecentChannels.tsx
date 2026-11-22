"use client";
// Discord のサイドバー上部に出てくる「最近アクセスしたチャンネル」相当のセクション。
// - サーバー内チャンネル一覧の最上部に表示
// - 折りたたみ可能(状態は localStorage で永続化)
// - 削除済みチャンネルは自動で pruning
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { ChevronDown, Clock, Hash, Volume2, Megaphone, Lock } from "lucide-react";
import { useRecentChannelsForServer } from "@/hooks/useRecentChannels";
import { pruneRecentChannels } from "@/lib/recentChannels";

const COLLAPSED_KEY = "xcord.recentChannels.collapsed";

export default function RecentChannels({
  serverId,
  channels,
  currentChannelId,
  onNavigate,
}: {
  serverId: string;
  channels: Array<{ id: string; name: string; type: string; isPrivate?: boolean }>;
  currentChannelId?: string;
  onNavigate?: () => void;
}) {
  const recents = useRecentChannelsForServer(serverId, 5);
  const [collapsed, setCollapsed] = useState<boolean>(() => {
    if (typeof window === "undefined") return false;
    return window.localStorage.getItem(COLLAPSED_KEY) === "1";
  });

  // 存在しないチャンネルを掃除する
  useEffect(() => {
    if (!channels || channels.length === 0) return;
    pruneRecentChannels(channels.map((c) => c.id));
  }, [channels]);

  const toggle = () => {
    const next = !collapsed;
    setCollapsed(next);
    try {
      window.localStorage.setItem(COLLAPSED_KEY, next ? "1" : "0");
    } catch {
      /* noop */
    }
  };

  // 2026-11-22 日次 #4: 記録に isPrivate が無い旧レコードでも、一覧
  // (channels prop) から引いて鍵アイコンを出す。
  const channelById = useMemo(
    () => new Map(channels.map((c) => [c.id, c])),
    [channels]
  );
  const filtered = useMemo(
    () => recents.filter((r) => r.channelId !== currentChannelId).slice(0, 5),
    [recents, currentChannelId]
  );

  if (filtered.length === 0) return null;

  return (
    <div className="recent-channels-section px-2 pt-2 pb-1 border-b border-app/40">
      <button
        type="button"
        onClick={toggle}
        className="w-full flex items-center gap-1 text-[10px] uppercase tracking-wider font-bold text-muted hover:text-primary transition-colors px-1 py-1"
        aria-expanded={!collapsed}
      >
        <ChevronDown
          size={11}
          className={`transition-transform ${collapsed ? "-rotate-90" : ""}`}
        />
        <Clock size={11} />
        <span>最近のチャンネル</span>
      </button>

      {!collapsed && (
        <ul className="mt-0.5 space-y-0.5">
          {filtered.map((r) => (
            <li key={`${r.serverId}-${r.channelId}`}>
              <Link
                href={`/servers/${r.serverId}/channels/${r.channelId}`}
                onClick={onNavigate}
                className="flex items-center gap-1.5 px-2 py-1 rounded text-sm text-muted hover:text-primary hover:bg-tertiary transition-colors group"
                title={`# ${r.channelName}`}
              >
                <ChannelTypeIcon type={r.channelType} isPrivate={r.isPrivate ?? channelById.get(r.channelId)?.isPrivate ?? false} />
                <span className="truncate flex-1">{r.channelName}</span>
                <span className="text-[10px] text-muted opacity-0 group-hover:opacity-100">
                  {formatRelative(r.visitedAt)}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function ChannelTypeIcon({ type, isPrivate }: { type: string; isPrivate?: boolean }) {
  const size = 13;
  if (isPrivate) return <Lock size={size} className="text-muted shrink-0" />;
  if (type === "voice") return <Volume2 size={size} className="text-muted shrink-0" />;
  if (type === "announcement")
    return <Megaphone size={size} className="text-muted shrink-0" />;
  return <Hash size={size} className="text-muted shrink-0" />;
}

function formatRelative(ts: number): string {
  const diff = Date.now() - ts;
  const min = Math.floor(diff / 60000);
  if (min < 1) return "たった今";
  if (min < 60) return `${min}分前`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h}時間前`;
  const d = Math.floor(h / 24);
  if (d < 7) return `${d}日前`;
  return `${Math.floor(d / 7)}週間前`;
}
