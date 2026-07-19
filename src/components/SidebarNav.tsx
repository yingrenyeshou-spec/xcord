"use client";
import { useEffect } from "react";
import { usePathname } from "next/navigation";
import { useSession, signOut } from "next-auth/react";
import Link from "next/link";
import { Home, Users, Bell, Mail, Settings, LogOut, Compass, User, Hash, Bookmark, Search, Keyboard } from "lucide-react";
import useSWR from "swr";
import Avatar from "./Avatar";
import UserBadge from "./UserBadge";
import { saveAccount } from "@/lib/savedAccounts";

const fetcher = (url: string) => fetch(url).then((r) => r.json());

export default function SidebarNav({ uiMode = "hybrid" }: { uiMode?: string }) {
  const { data: session } = useSession();
  const pathname = usePathname();
  const { data: me } = useSWR(session?.user ? "/api/me" : null, fetcher, { refreshInterval: 30000 });
  const { data: notifs } = useSWR("/api/notifications", fetcher, { refreshInterval: 15000 });
  const { data: servers } = useSWR(session?.user ? "/api/servers" : null, fetcher, { refreshInterval: 30000 });
  const unread = notifs?.filter((n: any) => !n.read && (n._kind !== undefined || n.type !== "comment")).length || 0;
  const replyGroups = notifs?.filter((n: any) => n._kind === "reply-group" && !n.read) || [];
  const replyUnreadTotal = replyGroups.reduce((a: number, g: any) => a + (g.count || 1), 0);

  useEffect(() => {
    if (!me?.username) return;
    saveAccount({ username: me.username, displayName: me.displayName, avatarUrl: me.avatarUrl });
  }, [me?.username, me?.displayName, me?.avatarUrl]);

  const inServer = pathname?.startsWith("/servers/");
  if (inServer) return null;

  const isX = uiMode === "x";
  // 「サーバーモード」= Discordのホーム画面寄り。タイムライン系(ホーム/話題を検索/ブックマーク)を
  // ナビから外し、DM・フレンド・通知・プロフィールだけを残した「セカンダリカラム」らしい見た目にする
  const isDiscord = uiMode === "discord";
  const profileHref = `/profile/${me?.username || session?.user?.name || ""}`;
  const serverHref = servers?.[0]?.id ? `/servers/${servers[0].id}` : "/servers/discover";

  return (
    <>
      <aside className={`hidden md:flex flex-col ${isX ? "w-[88px] xl:w-[275px]" : "w-64"} bg-secondary sidebar-shell`}>
        <div className="px-4 py-3 border-b border-app font-bold text-lg flex items-center gap-3 sidebar-brand">
          <div className={`h-10 w-10 rounded-full flex items-center justify-center font-black text-lg ${isX ? "bg-primary border border-app" : "accent-bg text-white"}`}>
            {isDiscord ? "S" : "X"}
          </div>
          <span className={isX ? "hidden xl:inline text-xl tracking-tight" : ""}>{isX ? "XCord" : isDiscord ? "ダイレクトメッセージ" : "SocialHub"}</span>
        </div>

        <button
          type="button"
          onClick={() => window.dispatchEvent(new CustomEvent("app:quickswitcher-open"))}
          className={`mx-2 mt-2 mb-1 flex items-center gap-2 rounded-2xl border border-app px-3 py-2 text-sm text-muted hover:bg-tertiary hover:text-primary transition-colors ${
            isX ? "justify-center xl:justify-between" : "justify-between"
          }`}
          title="クイック切り替え (Ctrl+K)"
        >
          <span className="flex items-center gap-2">
            <Search size={16} />
            <span className={isX ? "hidden xl:inline" : ""}>移動・検索</span>
          </span>
          <kbd className={`text-[10px] border border-app rounded px-1 ${isX ? "hidden xl:inline" : ""}`}>Ctrl K</kbd>
        </button>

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
          <NavItem href="/friends" icon={<Users size={22} />} label="フレンド" active={pathname?.startsWith("/friends")} compact={isX} />
          <NavItem href={profileHref} icon={<User size={22} />} label="プロフィール" active={pathname?.startsWith("/profile")} compact={isX} />
          <NavItem href="/settings" icon={<Settings size={22} />} label="設定" active={pathname?.startsWith("/settings")} compact={isX} />
          {session?.user?.isAdmin && <NavItem href="/admin" icon={<Settings size={22} />} label="管理画面" active={pathname === "/admin"} compact={isX} />}
        </nav>

        <div className="p-3 border-t border-app flex items-center gap-3">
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
            className="text-muted hover:text-primary shrink-0"
            title="ショートカット一覧 (Shift+/)"
          >
            <Keyboard size={18} />
          </button>
          <button onClick={() => signOut({ callbackUrl: "/login" })} className="text-muted hover:text-red-400 shrink-0" title="ログアウト">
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
      ${active ? "bg-tertiary text-primary" : "text-muted hover:bg-tertiary hover:text-primary hover:translate-x-0.5"}`}
    >
      {active && <span className="absolute left-0 top-1/2 -translate-y-1/2 w-1 h-5 rounded-full accent-bg animate-scale-in" />}
      {icon}
      <span className={`flex-1 ${compact ? "hidden xl:inline" : ""}`}>{label}</span>
      {badge > 0 && <span className="bg-red-500 text-white text-xs px-1.5 py-0.5 rounded-full animate-scale-in">{badge > 99 ? "99+" : badge}</span>}
    </Link>
  );
}

function MobileNav({ pathname, profileHref, serverHref, notificationCount }: { pathname: string; profileHref: string; serverHref: string; notificationCount: number }) {
  return (
    <nav className="mobile-nav md:hidden" aria-label="モバイルナビゲーション">
      <MobileNavItem href="/home" active={pathname === "/home"} icon={<Home size={22} />} label="ホーム" />
      <MobileNavItem href="/explore" active={pathname.startsWith("/explore")} icon={<Compass size={22} />} label="検索" />
      <MobileNavItem href="/notifications" active={pathname.startsWith("/notifications")} icon={<Bell size={22} />} label="通知" badge={notificationCount} />
      <MobileNavItem href="/dm" active={pathname.startsWith("/dm")} icon={<Mail size={22} />} label="DM" />
      <MobileNavItem href={serverHref} active={pathname.startsWith("/servers")} icon={<Hash size={22} />} label="サーバー" />
      <MobileNavItem href={profileHref} active={pathname.startsWith("/profile")} icon={<User size={22} />} label="プロフィール" />
    </nav>
  );
}

function MobileNavItem({ href, icon, label, active, badge }: any) {
  return (
    <Link href={href} className={`mobile-nav-item ${active ? "is-active" : ""}`}>
      <span className="relative inline-flex">
        {icon}
        {badge > 0 && <span className="mobile-nav-badge">{badge > 99 ? "99+" : badge}</span>}
      </span>
      <span className="text-[11px] leading-none">{label}</span>
    </Link>
  );
}
