"use client";
import { useEffect } from "react";
import { usePathname } from "next/navigation";
import { useSession, signOut } from "next-auth/react";
import Link from "next/link";
import { Home, Users, Bell, Mail, Settings, LogOut, Compass, User, Hash, Bookmark, Keyboard, Plus, Sparkles } from "lucide-react";
import useSWR from "swr";
import Avatar from "./Avatar";
import UserBadge from "./UserBadge";
import { LogoMark } from "./Logo";
import { cacheCurrentSessionToken } from "@/lib/savedAccounts";
import { getUiModeSpec } from "@/lib/uiModeSpec";

const fetcher = (url: string) => fetch(url).then((r) => r.json());

export default function SidebarNav({ uiMode = "hybrid" }: { uiMode?: string }) {
  const { data: session } = useSession();
  const pathname = usePathname();
  const { data: me } = useSWR(session?.user ? "/api/me" : null, fetcher, { refreshInterval: 30000 });
  const { data: notifs } = useSWR("/api/notifications", fetcher, { refreshInterval: 15000 });
  const { data: servers } = useSWR(session?.user ? "/api/servers" : null, fetcher, { refreshInterval: 30000 });
  const unread = notifs?.filter((n: any) => !n.read && n.type !== "comment").length || 0;
  const replyGroups = notifs?.filter((n: any) => n._kind === "reply-group" && !n.read) || [];
  const replyUnreadTotal = replyGroups.reduce((a: number, g: any) => a + (g.count || 1), 0);

  useEffect(() => {
    if (!me?.username) return;
    cacheCurrentSessionToken({ username: me.username, displayName: me.displayName, avatarUrl: me.avatarUrl });
  }, [me?.username, me?.displayName, me?.avatarUrl]);

  const inServer = pathname?.startsWith("/servers/");
  if (inServer) return null;

  const spec = getUiModeSpec(uiMode);
  const isX = !spec.sidebarWide;
  // 「サーバーモード」= Discordのホーム画面寄り。タイムライン系(ホーム/話題を検索/ブックマーク)を
  // ナビから外し、DM・フレンド・通知・プロフィールだけを残した「セカンダリカラム」らしい見た目にする
  const isDiscord = spec.hideTimelineNav;
  const profileHref = `/profile/${me?.username || session?.user?.name || ""}`;
  const serverHref = servers?.[0]?.id ? `/servers/${servers[0].id}` : "/servers/discover";

  return (
    <>
      <aside className={`hidden md:flex flex-col ${isX ? "w-[88px] xl:w-[275px]" : "w-64"} bg-secondary sidebar-shell`}>
        <div className="px-4 py-3 border-b border-app font-bold text-lg flex items-center gap-3 sidebar-brand">
          <LogoMark size={40} rounded="rounded-full" />
          <span className={isX ? "hidden xl:inline text-xl tracking-tight" : ""}>{isDiscord ? "ダイレクトメッセージ" : "Xcord"}</span>
        </div>


        <nav className="flex-1 p-2 space-y-1 overflow-y-auto">
          {!isDiscord && <NavItem href="/home" icon={<Home size={22} />} label="ホーム" active={pathname === "/home"} compact={isX} />}
          {!isDiscord && <NavItem href="/explore" icon={<Compass size={22} />} label="話題を検索" active={pathname?.startsWith("/explore")} compact={isX} />}
          <NavItem
            href="/notifications"
            icon={<Bell size={22} />}
            label="通知"
            active={pathname?.startsWith("/notifications")}
            badge={unread + replyUnreadTotal}
            compact={isX}
          />
          <NavItem href="/dm" icon={<Mail size={22} />} label="メッセージ" active={pathname?.startsWith("/dm")} compact={isX} />
          {isX && <NavItem href={serverHref} icon={<Hash size={22} />} label="サーバー" active={pathname?.startsWith("/servers")} compact={isX} />}
          {!isDiscord && <NavItem href="/bookmarks" icon={<Bookmark size={22} />} label="ブックマーク" active={pathname?.startsWith("/bookmarks")} compact={isX} />}
          <NavItem href="/studio" icon={<Sparkles size={22} />} label="Xcord AI Studio" active={pathname?.startsWith("/studio")} compact={isX} />
          <NavItem href="/friends" icon={<Users size={22} />} label="フレンド" active={pathname?.startsWith("/friends")} compact={isX} />
          <NavItem href={profileHref} icon={<User size={22} />} label="プロフィール" active={pathname?.startsWith("/profile")} compact={isX} />
          <NavItem href="/settings" icon={<Settings size={22} />} label="設定" active={pathname?.startsWith("/settings")} compact={isX} />
          {session?.user?.isAdmin && <NavItem href="/admin" icon={<Settings size={22} />} label="管理画面" active={pathname === "/admin"} compact={isX} />}
        </nav>

        <div className="p-3 border-t border-app flex items-center gap-3 glass-panel rounded-t-2xl sidebar-account">
          <Avatar src={me?.avatarUrl || session?.user?.image} name={me?.displayName || session?.user?.name} size={40} />
          <div className={`flex-1 text-sm truncate ${isX ? "hidden xl:block" : ""}`}>
            <div className="font-medium text-primary truncate inline-flex items-center gap-1.5">
              {me?.displayName || session?.user?.name}
              <UserBadge isVerified={me?.isVerified ?? (session?.user as any)?.isVerified} isAdmin={session?.user?.isAdmin} size={14} />
            </div>
            <div className="text-muted text-xs truncate">@{me?.username || session?.user?.name}</div>
          </div>
          <button
            onClick={() => window.dispatchEvent(new CustomEvent("app:shortcuts-open"))}
            className="text-muted hover:text-primary shrink-0 rounded-xl p-2 hover:bg-tertiary transition-colors"
            title="ショートカット一覧 (Shift+/)"
            aria-label="ショートカット一覧"
          >
            <Keyboard size={18} />
          </button>
          <button onClick={() => signOut({ callbackUrl: "/login" })} className="text-muted hover:text-red-400 shrink-0 rounded-xl p-2 hover:bg-red-500/10 transition-colors" title="ログアウト" aria-label="ログアウト">
            <LogOut size={18} />
          </button>
        </div>
      </aside>

      <MobileNav
        profileHref={profileHref}
        serverHref={serverHref}
        pathname={pathname || ""}
        notificationCount={unread + replyUnreadTotal}
      />
    </>
  );
}

function NavItem({ href, icon, label, active, badge, compact }: any) {
  return (
    <Link
      href={href}
      className={`relative flex items-center gap-3 px-3 py-2.5 rounded-2xl text-sm transition-all press-scale nav-item
      ${active ? "bg-tertiary text-primary shadow-[0_10px_28px_rgba(0,0,0,.18)]" : "text-muted hover:bg-tertiary hover:text-primary hover:translate-x-0.5"}`}
    >
      {active && <span className="absolute left-0 top-1.5 bottom-1.5 w-1 rounded-full accent-bg animate-scale-in" />}
      {icon}
      <span className={`flex-1 ${compact ? "hidden xl:inline" : ""}`}>{label}</span>
      {badge > 0 && <span className="bg-red-500 text-white text-xs px-1.5 py-0.5 rounded-full animate-scale-in">{badge > 99 ? "99+" : badge}</span>}
    </Link>
  );
}

function MobileNav({ pathname, profileHref, serverHref, notificationCount }: { pathname: string; profileHref: string; serverHref: string; notificationCount: number }) {
  // チャンネル詳細画面(=/servers/[id]/channels/...)や、DM/グループの個別会話画面では
  // モバイルナビを非表示にして、固定ナビが入力欄と重なって隠れないようにする。
  const inChannelDetail = /^\/servers\/[^/]+\/channels\//.test(pathname);
  const inDmOrGroupChat = /^\/dm\/[^/]+$/.test(pathname) || /^\/groups\/[^/]+$/.test(pathname);
  if (inChannelDetail || inDmOrGroupChat) return null;

  // Xの実タブ数(5)に寄せてスリム化。サーバー一覧はMobileServerStrip(上部の横並び)に、
  // 設定はそのストリップの末尾に移した。ここは「投稿・発見・通知・DM・自分」だけに絞り、
  // Discordらしさは中央の投稿FABとバッジ・アクセントカラーで表現する。
  const showComposeFab = pathname === "/home" || pathname.startsWith("/explore");

  return (
    <>
      {showComposeFab && (
        <button
          type="button"
          onClick={() => window.dispatchEvent(new CustomEvent("app:compose-open"))}
          className="mobile-compose-fab md:hidden press-scale"
          aria-label="投稿する"
        >
          <Plus size={24} strokeWidth={2.5} />
        </button>
      )}
      <nav className="mobile-nav md:hidden" aria-label="モバイルナビゲーション">
        <MobileNavItem href="/home" active={pathname === "/home"} icon={<Home size={23} />} label="ホーム" />
        <MobileNavItem href="/explore" active={pathname.startsWith("/explore")} icon={<Compass size={23} />} label="検索" />
        <MobileNavItem href="/notifications" active={pathname.startsWith("/notifications")} icon={<Bell size={23} />} label="通知" badge={notificationCount} />
        <MobileNavItem href="/dm" active={pathname.startsWith("/dm")} icon={<Mail size={23} />} label="DM" />
        <MobileNavItem href={profileHref} active={pathname.startsWith("/profile") || pathname.startsWith("/settings")} icon={<User size={23} />} label="自分" />
      </nav>
    </>
  );
}

function MobileNavItem({ href, icon, label, active, badge }: any) {
  return (
    <Link href={href} className={`mobile-nav-item ${active ? "is-active" : ""}`}>
      <span className="mobile-nav-item-pill" />
      <span className="relative inline-flex">
        {icon}
        {badge > 0 && <span className="mobile-nav-badge">{badge > 99 ? "99+" : badge}</span>}
      </span>
      <span className="text-[11px] leading-none">{label}</span>
    </Link>
  );
}