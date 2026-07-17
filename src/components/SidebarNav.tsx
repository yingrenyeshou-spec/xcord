"use client";
import { useEffect } from "react";
import { usePathname } from "next/navigation";
import { useSession, signOut } from "next-auth/react";
import Link from "next/link";
import { Home, Users, Bell, Mail, Settings, LogOut, Compass, Hash, UserRoundPlus } from "lucide-react";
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

  return (
    <aside className={`flex flex-col ${isX ? "w-24 xl:w-72" : "w-64"} bg-secondary sidebar-shell`}>
      <div className="px-4 py-3 border-b border-app font-bold text-lg flex items-center gap-2 sidebar-brand">
        <Hash size={20} className="accent" />
        <span className={isX ? "hidden xl:inline" : ""}>{isX ? "XHub" : "SocialHub"}</span>
      </div>
      <nav className="flex-1 p-2 space-y-1 overflow-y-auto">
        <NavItem href="/home" icon={<Home size={20} />} label="ホーム" active={pathname === "/home"} compact={isX} />
        <NavItem href="/explore" icon={<Compass size={20} />} label="探索" active={pathname?.startsWith("/explore")} compact={isX} />
        <NavItem
          href="/notifications"
          icon={<Bell size={20} />}
          label="通知"
          active={pathname?.startsWith("/notifications")}
          badge={unread + replyUnreadTotal}
          compact={isX}
        />
        <NavItem href="/dm" icon={<Mail size={20} />} label="ダイレクトメッセージ" active={pathname?.startsWith("/dm")} compact={isX} />
        <NavItem href="/friends" icon={<Users size={20} />} label="フレンド" active={pathname?.startsWith("/friends")} compact={isX} />
        <NavItem href={`/profile/${session?.user?.name}`} icon={<Users size={20} />} label="プロフィール" active={pathname?.startsWith("/profile")} compact={isX} />
        <NavItem href="/settings" icon={<Settings size={20} />} label="設定" active={pathname?.startsWith("/settings")} compact={isX} />
        {session?.user?.isAdmin && <NavItem href="/admin" icon={<Settings size={20} />} label="管理画面" active={pathname === "/admin"} compact={isX} />}
        <NavItem href="/register" icon={<UserRoundPlus size={20} />} label="別アカウント作成" active={pathname === "/register"} compact={isX} />
      </nav>
      <div className="p-3 border-t border-app flex items-center gap-2">
        <Avatar src={session?.user?.image} name={session?.user?.name} size={36} />
        <div className={`flex-1 text-sm truncate ${isX ? "hidden xl:block" : ""}`}>
          <div className="font-medium text-primary truncate inline-flex items-center gap-1.5">
            {me?.displayName || session?.user?.name}
            <UserBadge isVerified={me?.isVerified ?? (session?.user as any)?.isVerified} isAdmin={session?.user?.isAdmin} size={14} />
          </div>
          <div className="text-muted text-xs">{me?.hideOnlineStatus ? "オンライン表示を隠しています" : "オンライン"}</div>
        </div>
        <button onClick={() => signOut({ callbackUrl: "/login" })} className="text-muted hover:text-red-400" title="ログアウト">
          <LogOut size={18} />
        </button>
      </div>
    </aside>
  );
}

function NavItem({ href, icon, label, active, badge, compact }: any) {
  return (
    <Link
      href={href}
      className={`relative flex items-center gap-3 px-3 py-2 rounded-2xl text-sm transition-all press-scale nav-item
      ${active ? "bg-tertiary text-primary" : "text-muted hover:bg-tertiary hover:text-primary hover:translate-x-0.5"}`}
    >
      {active && <span className="absolute left-0 top-1/2 -translate-y-1/2 w-1 h-5 rounded-full accent-bg animate-scale-in" />}
      {icon}
      <span className={`flex-1 ${compact ? "hidden xl:inline" : ""}`}>{label}</span>
      {badge > 0 && <span className="bg-red-500 text-white text-xs px-1.5 py-0.5 rounded-full animate-scale-in">{badge}</span>}
    </Link>
  );
}
