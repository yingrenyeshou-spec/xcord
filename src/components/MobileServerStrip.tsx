"use client";
// モバイル専用: Discordの「サーバーレール」をX風タイムラインの上に横並びで再現したもの。
// 下部の mobile-nav(Xのタブバー)とセットで使うことで、
// 「Xのタブバー + Discordのサーバー列」が同一画面に同居するハイブリッド構成になる。
// サーバー詳細画面内では従来通り縦のServerRailが出るため、ここでは表示しない。
import Link from "next/link";
import { usePathname } from "next/navigation";
import useSWR from "swr";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Plus, Compass, Settings, Sparkles, CheckCheck, Bell, BellOff, UserPlus, LogOut, Check } from "lucide-react";
import { useSession } from "next-auth/react";
import { getUiModeSpec } from "@/lib/uiModeSpec";
import dynamic from "next/dynamic";

// PERF-1207-A: サーバー作成モーダルは開くまで読まない (ServerRail と同じ)。
const CreateServerModal = dynamic(() => import("@/components/CreateServerModal"), { ssr: false });
const ServerInviteModal = dynamic(() => import("@/components/ServerInviteModal"), { ssr: false });
import { useReadStatesCached } from "@/hooks/useSharedData";
import {isAllowedPostImageUrl, optimizedImageUrl} from "@/lib/imagekitUrl";

const fetcher = async (url: string) => {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
};

export default function MobileServerStrip({ uiMode = "hybrid" }: { uiMode?: string }) {
  const spec = getUiModeSpec(uiMode);
  const pathname = usePathname();
  const router = useRouter();
  // サーバー一覧は軽量エンドポイント /api/servers/rail を使う (ServerRail・
  // SidebarNav と同じ SWR キー。5 分ポーリング＋ソケット更新を共有し、
  // ここからの追加リクエストは出ない)。使うのは id / name / iconUrl だけ。
  const { data: servers, mutate } = useSWR("/api/servers/rail", fetcher);
  // /api/read-states は ServerRail が 60 秒でポーリングしているため、ここは
  // キャッシュ読み取りのみ (重複ポーリング防止)。
  const { data: rs, mutate: mutateRs } = useReadStatesCached();
  const [showCreate, setShowCreate] = useState(false);
  const { data: session } = useSession();
  const meId = (session?.user as any)?.id;
  // U-10: モバイルのストリップにはサーバーメニューが無いため、ここで持つ
  // (ServerRail のメニューはモバイルの非サーバー画面では表示されない)。
  const [serverMenu, setServerMenu] = useState<{ x: number; y: number; server: any } | null>(null);
  const [inviteServerId, setInviteServerId] = useState<string | null>(null);
  // DM 一覧と同型の長押し (500ms)。
  const longPressTimer = useRef<any>(null);
  const suppressClickUntilRef = useRef(0);
  const longPressFiredRef = useRef(false);
  const cancelLongPress = () => {
    if (longPressTimer.current) { window.clearTimeout(longPressTimer.current); longPressTimer.current = null; }
  };
  const startLongPress = (e: React.TouchEvent, server: any) => {
    const touch = e.touches[0];
    if (!touch) return;
    const { clientX: x, clientY: y } = touch;
    cancelLongPress();
    longPressFiredRef.current = false;
    longPressTimer.current = window.setTimeout(() => {
      longPressFiredRef.current = true;
      // 長押し後に発生する合成クリックでサーバーが開かないようにする
      suppressClickUntilRef.current = Date.now() + 700;
      setServerMenu({ x, y, server });
    }, 500);
  };
  // 2026-12-15 日次 #20: 抑制期限はタイマー発火時 (500ms) の +700ms 固定
  // だったため、合計1.2秒超長押しして離すと合成クリックが通り遷移していた。
  // 指を離した時点で抑制期限を再設定する (メニューが開いた場合のみ。
  // 通常タップのクリックは止めない)。
  const endLongPress = () => {
    cancelLongPress();
    if (longPressFiredRef.current) suppressClickUntilRef.current = Date.now() + 700;
    longPressFiredRef.current = false;
  };
  const serverNotifyLevel = (serverId: string) =>
    (rs?.mutes?.servers || []).find((m: any) => m.serverId === serverId)?.notifyLevel || "all";
  const markServerRead = async (serverId: string) => {
    await fetch("/api/read-states", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ serverId }) }).catch(() => {});
    void mutateRs();
  };
  const setServerNotify = async (serverId: string, level: "all" | "mentions" | "none") => {
    await fetch(`/api/servers/${serverId}/mute`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ notifyLevel: level }) }).catch(() => {});
    void mutateRs();
  };
  const toggleServerMute = async (server: any) => {
    await fetch(`/api/servers/${server.id}/mute`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ muted: !mutedServerIds.has(server.id) }) }).catch(() => {});
    void mutateRs();
  };
  const leaveServer = async (server: any) => {
    if (!confirm(`「${server.name}」から退出しますか？`)) return;
    try {
      const detail = await fetcher(`/api/servers/${server.id}`);
      const myMember = (detail?.members || []).find((m: any) => m.userId === meId);
      if (!myMember) {
        window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "サーバーからの退出に失敗しました。", kind: "discord" } }));
        return;
      }
      const res = await fetch(`/api/servers/${server.id}/members/${myMember.id}`, { method: "DELETE" });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: (data as any)?.error || "サーバーからの退出に失敗しました。", kind: "discord" } }));
        return;
      }
      await mutate();
      if (pathname?.startsWith(`/servers/${server.id}`)) router.replace("/dm");
    } catch {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "サーバーからの退出に失敗しました。通信環境を確認してください", kind: "discord" } }));
    }
  };
  // B班 2026-11-24: 今開いているサーバーをストリップ内にスクロールして見せる。
  // サーバーが多いと選択中が画面外に隠れたままになるため。
  const activeItemRef = useRef<HTMLAnchorElement | null>(null);
  useEffect(() => {
    activeItemRef.current?.scrollIntoView({ behavior: "smooth", inline: "nearest", block: "nearest" });
  }, [pathname]);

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
  const mutedServerIds = new Set((rs?.mutes?.servers || []).filter((s: any) => s.muted).map((s: any) => s.serverId));
  const menuServer = serverMenu?.server;
  const menuNotifyLevel = menuServer ? serverNotifyLevel(menuServer.id) : "all";
  const menuMuted = menuServer ? mutedServerIds.has(menuServer.id) : false;

  // /api/servers は 401 などで { error } を返すことがある。SWR の data に
  // そのまま入ると servers?.map が「b.map is not a function」で落ちるため、
  // 配列でなければ空扱いにする（fetcher が非 OK を throw するので通常は到達しない）。
  const serverList: any[] = Array.isArray(servers) ? servers : [];
  // (従来ここにあった名前 + 公開トグルのみのモーダルは削除)。
  return (
    <div className="mobile-server-strip md:hidden">
      <div className="mobile-server-strip-scroll no-scrollbar">
        {serverList.map((s: any) => {
          const unread = serverUnread.get(s.id) || { count: 0, mentions: 0 };
          const hasUnread = unread.count > 0;
          const mentionCount = unread.mentions;
          // B班 2026-11-24: 選択中のサーバーがどれか分かるようにする。
          // 従来は選択表示が無く、ストリップから今いるサーバーが分からなかった。
          const isActive = !!pathname?.startsWith(`/servers/${s.id}`);
          // B班 2026-11-24 後半: レールと同じく前回開いていたテキストチャンネルへ
          // 直行する（/servers/[id] の概要→リダイレクトの2段ホップを省く）。
          // 保存が無い/消えた場合はチャンネル画面側が先頭チャンネルへ振り分ける。
          let href = `/servers/${s.id}`;
          try {
            const last = typeof window !== "undefined" ? localStorage.getItem(`lastChannel:${s.id}`) : null;
            if (last) href = `/servers/${s.id}/channels/${last}`;
          } catch {}
          return (
            <Link
              key={s.id}
              ref={isActive ? activeItemRef : undefined}
              href={href}
              onMouseEnter={() => { try { router.prefetch(href); } catch {} }}
              onFocus={() => { try { router.prefetch(href); } catch {} }}
              aria-current={isActive ? "page" : undefined}
              className={`mobile-server-item ${isActive ? "is-active" : ""}`}
              title={s.name}
              onTouchStart={(e) => startLongPress(e, s)}
              onTouchMove={cancelLongPress}
              onTouchEnd={endLongPress}
              onTouchCancel={endLongPress}
              onClick={(e) => { if (Date.now() < suppressClickUntilRef.current) e.preventDefault(); }}
            >
              <span
                className="mobile-server-avatar"
                style={{ background: s.iconUrl && isAllowedPostImageUrl(s.iconUrl) ? undefined : "var(--bg-tertiary)" }}
              >
                {/* B1以前の任意ホストアイコンは描画せずイニシャルに落とす。 */}
                {s.iconUrl && isAllowedPostImageUrl(s.iconUrl) ? (
                  <img loading="lazy" src={optimizedImageUrl(s.iconUrl, 96)} className="w-full h-full rounded-[inherit] object-cover" alt="" />
                ) : (
                  s.name.slice(0, 2).toUpperCase()
                )}
                {mentionCount > 0 && <span className="mobile-server-badge">{mentionCount > 99 ? "99+" : mentionCount}</span>}
                {mentionCount === 0 && hasUnread && <span className="mobile-server-dot" />}
              </span>
              {/* B班 2026-11-24: 未読/選択中の白ピル（本家のレールと同じ表現）。 */}
              {(isActive || hasUnread) && (
                <span className={`mobile-server-pill ${isActive ? "is-active" : ""}`} aria-hidden="true" />
              )}
              {/* C-F2: サーバー名ラベルは出さない（アイコンのみ）。
                  名前は Link の title 属性で表示される。 */}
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
        <CreateServerModal
          onClose={() => setShowCreate(false)}
          onCreated={async (data) => {
            await mutate();
            if (data?.id) router.push(`/servers/${data.id}`);
          }}
        />
      )}

      {serverMenu && menuServer && (
        <>
          <button type="button" className="fixed inset-0 z-40 cursor-default" aria-label="サーバーメニューを閉じる" onClick={() => setServerMenu(null)} />
          <div
            className="fixed z-50 min-w-[220px] overflow-hidden rounded-md border border-app bg-secondary shadow-2xl py-1 text-sm"
            style={{
              left: Math.max(12, Math.min(serverMenu.x, typeof window !== "undefined" ? window.innerWidth - 232 : serverMenu.x)),
              top: Math.max(12, Math.min(serverMenu.y, typeof window !== "undefined" ? window.innerHeight - 320 : serverMenu.y)),
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-3 py-1.5 text-xs text-muted truncate">{menuServer.name}</div>
            <button className="w-full text-left px-3 py-1.5 hover:bg-tertiary flex items-center gap-2" onClick={() => { void markServerRead(menuServer.id); setServerMenu(null); }}>
              <CheckCheck size={14} /> すべて既読にする
            </button>
            <button className="w-full text-left px-3 py-1.5 hover:bg-tertiary flex items-center gap-2" onClick={() => { void toggleServerMute(menuServer); setServerMenu(null); }}>
              {menuMuted ? <Bell size={14} /> : <BellOff size={14} />} {menuMuted ? "ミュートを解除" : "サーバーをミュート"}
            </button>
            <div className="my-1 border-t border-app" />
            <div className="px-3 py-1 text-xs text-muted uppercase">通知</div>
            {([["all", "すべて通知"], ["mentions", "メンションのみ"], ["none", "通知しない"]] as const).map(([value, label]) => (
              <button key={value} className={`w-full text-left px-3 py-1.5 hover:bg-tertiary flex items-center justify-between ${menuNotifyLevel === value ? "text-primary font-medium" : ""}`} onClick={() => { void setServerNotify(menuServer.id, value); setServerMenu(null); }}>
                {label}
                {menuNotifyLevel === value && <Check size={14} />}
              </button>
            ))}
            <div className="my-1 border-t border-app" />
            <button className="w-full text-left px-3 py-1.5 hover:bg-tertiary flex items-center gap-2" onClick={() => { setInviteServerId(menuServer.id); setServerMenu(null); }}>
              <UserPlus size={14} /> 招待を作成
            </button>
            {menuServer.ownerId !== meId && (
              <button className="w-full text-left px-3 py-1.5 hover:bg-red-500/10 text-red-400 flex items-center gap-2" onClick={() => { setServerMenu(null); void leaveServer(menuServer); }}>
                <LogOut size={14} /> サーバーから退出
              </button>
            )}
          </div>
        </>
      )}
      {inviteServerId && (
        <ServerInviteModal serverId={inviteServerId} onClose={() => setInviteServerId(null)} />
      )}
    </div>
  );
}
