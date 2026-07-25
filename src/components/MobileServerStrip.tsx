"use client";
// モバイル専用: Discordの「サーバーレール」をX風タイムラインの上に横並びで再現したもの。
// 下部の mobile-nav(Xのタブバー)とセットで使うことで、
// 「Xのタブバー + Discordのサーバー列」が同一画面に同居するハイブリッド構成になる。
// サーバー詳細画面内では従来通り縦のServerRailが出るため、ここでは表示しない。
import Link from "next/link";
import { usePathname } from "next/navigation";
import useSWR from "swr";
import { useState } from "react";
import { Plus, Compass, Settings, Sparkles } from "lucide-react";
import { getUiModeSpec } from "@/lib/uiModeSpec";

const fetcher = (url: string) => fetch(url).then((r) => r.json());

export default function MobileServerStrip({ uiMode = "hybrid" }: { uiMode?: string }) {
  const spec = getUiModeSpec(uiMode);
  const pathname = usePathname();
  const { data: servers, mutate } = useSWR("/api/servers", fetcher);
  const { data: rs } = useSWR("/api/read-states", fetcher, { refreshInterval: 8000 });
  const [showCreate, setShowCreate] = useState(false);
  const [name, setName] = useState("");
  const [isPublic, setIsPublic] = useState(true);

  // Xモードでは意図的にDiscord要素(サーバー)を隠す設計を尊重し、ここでは出さない
  if (!spec.showMobileServerStrip) return null;
  // サーバー詳細/チャンネル画面では縦のServerRailが主役になるため重複表示しない。
  // DM個別チャット・グループチャットもフルスクリーン表示が優先のため同様に隠す。
  const isFullScreenChat =
    pathname?.startsWith("/servers") ||
    /^\/dm\/[^/]+$/.test(pathname || "") ||
    /^\/groups\/[^/]+$/.test(pathname || "");
  if (isFullScreenChat) return null;

  const serverUnread = new Map<string, { count: number; mentions: number }>();
  for (const s of rs?.servers || []) {
    serverUnread.set(s.serverId, { count: s.count || 0, mentions: s.mentions || 0 });
  }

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

  return (
    <div className="mobile-server-strip md:hidden">
      <div className="mobile-server-strip-scroll no-scrollbar">
        {servers?.map((s: any) => {
          const unread = serverUnread.get(s.id) || { count: 0, mentions: 0 };
          const hasUnread = unread.count > 0;
          const mentionCount = unread.mentions;
          return (
            <Link key={s.id} href={`/servers/${s.id}`} className="mobile-server-item" title={s.name}>
              <span
                className={`mobile-server-avatar ${hasUnread ? "is-unread" : ""}`}
                style={{ background: s.iconUrl ? undefined : "var(--bg-tertiary)" }}
              >
                {s.iconUrl ? (
                  <img src={s.iconUrl} className="w-full h-full rounded-[inherit] object-cover" alt="" />
                ) : (
                  s.name.slice(0, 2).toUpperCase()
                )}
                {mentionCount > 0 && <span className="mobile-server-badge">{mentionCount > 99 ? "99+" : mentionCount}</span>}
                {mentionCount === 0 && hasUnread && <span className="mobile-server-dot" />}
              </span>
              <span className="mobile-server-label">{s.name}</span>
            </Link>
          );
        })}

        <button className="mobile-server-item" onClick={() => setShowCreate(true)}>
          <span className="mobile-server-avatar mobile-server-avatar-action">
            <Plus size={18} />
          </span>
          <span className="mobile-server-label">作成</span>
        </button>

        <Link href="/servers/discover" className="mobile-server-item">
          <span className="mobile-server-avatar mobile-server-avatar-action">
            <Compass size={18} />
          </span>
          <span className="mobile-server-label">探す</span>
        </Link>

        <Link href="/studio" className="mobile-server-item">
          <span className="mobile-server-avatar mobile-server-avatar-action">
            <Sparkles size={18} />
          </span>
          <span className="mobile-server-label">AI Studio</span>
        </Link>

        <Link href="/settings" className="mobile-server-item">
          <span className="mobile-server-avatar mobile-server-avatar-action">
            <Settings size={18} />
          </span>
          <span className="mobile-server-label">設定</span>
        </Link>
      </div>

      {showCreate && (
        <div className="modal-overlay fixed inset-0 bg-black/60 flex items-center justify-center z-50" onClick={() => setShowCreate(false)}>
          <div className="modal-panel card w-[calc(100%-32px)] max-w-sm" onClick={(e) => e.stopPropagation()}>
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
    </div>
  );
}
