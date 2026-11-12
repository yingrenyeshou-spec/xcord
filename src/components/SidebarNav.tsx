"use client";
import { useEffect } from "react";
import { usePathname } from "next/navigation";
import { useSession, signOut } from "next-auth/react";
import Link from "next/link";
import { Home, Users, Bell, Mail, Settings, LogOut, Compass, User, Hash, Bookmark, Keyboard, Plus, Sparkles, Feather } from "lucide-react";
import useSWR from "swr";
import Avatar from "./Avatar";
import UserBadge from "./UserBadge";
import { LogoMark } from "./Logo";
import { cacheCurrentSessionToken } from "@/lib/savedAccounts";
import { getUiModeSpec } from "@/lib/uiModeSpec";
import { useUnread } from "@/hooks/useUnread";

const fetcher = (url: string) => fetch(url).then((r) => r.json());

export default function SidebarNav({ uiMode = "hybrid" }: { uiMode?: string }) {
  const { data: session } = useSession();
  const pathname = usePathname();
  const { data: me } = useSWR(session?.user ? "/api/me" : null, fetcher, { refreshInterval: 30000 });
  const { data: notifs } = useSWR("/api/notifications", fetcher, {
    // P0-10: 15秒→30秒に延ばす。通知バッジはソケットでも更新されるため、
    // ポーリングは保険のみ。重い全件取得の頻度を下げる。
    refreshInterval: 30000,
  });
  const { data: servers } = useSWR(session?.user ? "/api/servers" : null, fetcher, { refreshInterval: 30000 });
  const { unread: msgUnread } = useUnread();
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
  const isX = !spec.sidebarWide;           // X モード: 細いサイドバー
  const isDiscord = spec.hideTimelineNav;   // Discord モード: タイムラインナビ非表示
  const profileHref = `/profile/${me?.username || session?.user?.name || ""}`;
  const serverHref = servers?.[0]?.id ? `/servers/${servers[0].id}` : "/servers/discover";
  const totalNotifCount = unread + replyUnreadTotal;

  return (
    <>
      <aside className={`hidden md:flex flex-col ${isX ? "w-[72px] xl:w-[280px]" : "w-64"} sidebar-shell`}>
        {/* ブランドロゴ */}
        <div className={`sidebar-brand flex items-center ${isX ? "justify-center xl:justify-start px-4 py-3 xl:px-5" : "px-5 py-4"} gap-3`}>
          <LogoMark size={isX ? 36 : 34} rounded="rounded-full" className="shrink-0" />
          <span className={`font-extrabold tracking-tight text-xl text-primary ${isX ? "hidden xl:inline" : ""}`}>
            {isDiscord ? "メッセージ" : "Xcord"}
          </span>
        </div>

        {/* ナビゲーション */}
        <nav className={`flex-1 overflow-y-auto ${isX ? "px-2 py-2" : "px-3 py-2"} space-y-0.5`}>
          {!isDiscord && (
            <NavItem href="/home" icon={<Home size={22} />} label="ホーム" active={pathname === "/home"} compact={isX} />
          )}
          {!isDiscord && (
            <NavItem href="/explore" icon={<Compass size={22} />} label="話題を検索" active={pathname?.startsWith("/explore")} compact={isX} />
          )}
          <NavItem
            href="/notifications"
            icon={<Bell size={22} />}
            label="通知"
            active={pathname?.startsWith("/notifications")}
            badge={totalNotifCount}
            compact={isX}
          />
          <NavItem
            href="/dm"
            icon={<Mail size={22} />}
            label="メッセージ"
            active={pathname?.startsWith("/dm") || pathname?.startsWith("/groups")}
            badge={msgUnread.messageTotal}
            compact={isX}
          />
          {isX && (
            <NavItem href={serverHref} icon={<Hash size={22} />} label="サーバー" active={pathname?.startsWith("/servers")} compact={isX} />
          )}
          {!isDiscord && (
            <NavItem href="/bookmarks" icon={<Bookmark size={22} />} label="ブックマーク" active={pathname?.startsWith("/bookmarks")} compact={isX} />
          )}
          <NavItem href="/studio" icon={<Sparkles size={22} />} label="AI Studio" active={pathname?.startsWith("/studio")} compact={isX} />
          <NavItem href="/friends" icon={<Users size={22} />} label="フレンド" active={pathname?.startsWith("/friends")} compact={isX} />
          <NavItem href={profileHref} icon={<User size={22} />} label="プロフィール" active={pathname?.startsWith("/profile")} compact={isX} />
          <NavItem href="/settings" icon={<Settings size={22} />} label="設定" active={pathname?.startsWith("/settings")} compact={isX} />
          {session?.user?.isAdmin && (
            <NavItem href="/admin" icon={<Settings size={22} />} label="管理" active={pathname === "/admin"} compact={isX} />
          )}

          {/* Xスタイルの「投稿する」ボタン */}
          {!isDiscord && (
            <div className={`mt-3 ${isX ? "flex justify-center xl:block" : ""}`}>
              <button
                type="button"
                onClick={() => window.dispatchEvent(new CustomEvent("app:compose-open"))}
                className={`sidebar-compose-btn press-scale ${isX ? "w-12 h-12 rounded-full xl:w-full xl:h-auto xl:rounded-full xl:py-3.5" : "w-full rounded-full py-3.5"}`}
                aria-label="投稿する"
              >
                <Feather size={20} className={isX ? "xl:hidden" : "hidden"} />
                <span className={`font-bold text-[15px] ${isX ? "hidden xl:inline" : ""}`}>投稿する</span>
              </button>
            </div>
          )}
        </nav>

        {/* アカウントパネル */}
        <div className={`sidebar-account border-t border-app p-3 flex items-center gap-2.5 ${isX ? "mx-0" : "mx-2 mb-2 rounded-2xl"}`}>
          <Avatar src={me?.avatarUrl || session?.user?.image} name={me?.displayName || session?.user?.name} size={38} className="shrink-0" />
          <div className={`flex-1 text-sm truncate min-w-0 ${isX ? "hidden xl:block" : ""}`}>
            <div className="font-bold text-primary truncate inline-flex items-center gap-1">
              {me?.displayName || session?.user?.name}
              <UserBadge isVerified={me?.isVerified ?? (session?.user as any)?.isVerified} isAdmin={session?.user?.isAdmin} size={14} />
            </div>
            <div className="text-muted text-xs truncate">@{me?.username || session?.user?.name}</div>
          </div>
          <div className={`flex items-center gap-1 ${isX ? "hidden xl:flex" : ""}`}>
            <button
              onClick={() => window.dispatchEvent(new CustomEvent("app:shortcuts-open"))}
              className="text-muted hover:text-primary p-1.5 rounded-lg hover:bg-tertiary transition-colors"
              title="ショートカット一覧"
              aria-label="ショートカット一覧"
            >
              <Keyboard size={17} />
            </button>
            <button
              onClick={() => signOut({ callbackUrl: "/login" })}
              className="text-muted hover:text-red-400 p-1.5 rounded-lg hover:bg-red-500/10 transition-colors"
              title="ログアウト"
              aria-label="ログアウト"
            >
              <LogOut size={17} />
            </button>
          </div>
        </div>
      </aside>

      <MobileNav
        profileHref={profileHref}
        serverHref={serverHref}
        pathname={pathname || ""}
        notificationCount={totalNotifCount}
        messageCount={msgUnread.messageTotal}
      />
    </>
  );
}

function NavItem({ href, icon, label, active, badge, compact }: any) {
  return (
    <Link
      href={href}
      className={`nav-item relative flex items-center gap-3 px-3 py-2.5 rounded-2xl text-[15px] transition-all
        ${compact ? "justify-center xl:justify-start" : ""}
        ${active
          ? "bg-accent/10 text-primary font-bold"
          : "text-muted font-normal hover:bg-tertiary hover:text-primary"
        }`}
    >
      {/* アクティブ左インジケーター(Discordスタイル) */}
      {active && !compact && (
        <span className="absolute left-0 top-2 bottom-2 w-[3px] rounded-full accent-bg animate-scale-in" />
      )}
      <span className={`transition-transform ${active ? "scale-105" : ""}`}>{icon}</span>
      <span className={`flex-1 ${compact ? "hidden xl:inline" : ""}`}>{label}</span>
      {badge > 0 && (
        <span className={`bg-red-500 text-white text-[11px] font-bold px-1.5 py-0.5 rounded-full min-w-[18px] text-center ${compact ? "hidden xl:inline-block" : ""}`}>
          {badge > 99 ? "99+" : badge}
        </span>
      )}
      {/* コンパクト時のバッジは右上小丸 */}
      {badge > 0 && compact && (
        <span className="xl:hidden absolute top-1 right-1 w-2 h-2 rounded-full bg-red-500" />
      )}
    </Link>
  );
}

function MobileNav({ pathname, profileHref, serverHref, notificationCount, messageCount = 0 }: {
  pathname: string;
  profileHref: string;
  serverHref: string;
  notificationCount: number;
  messageCount?: number;
}) {
  const inChannelDetail = /^\/servers\/[^/]+\/channels\//.test(pathname);
  const inDmOrGroupChat = /^\/dm\/[^/]+$/.test(pathname) || /^\/groups\/[^/]+$/.test(pathname);
  if (inChannelDetail || inDmOrGroupChat) return null;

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
        <MobileNavItem href="/dm" active={pathname.startsWith("/dm") || pathname.startsWith("/groups")} icon={<Mail size={23} />} label="DM" badge={messageCount} />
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
      <span className="text-[11px] leading-none font-medium">{label}</span>
    </Link>
  );
}
