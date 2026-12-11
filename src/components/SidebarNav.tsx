"use client";
import { useEffect, useState, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import { useSession } from "next-auth/react";
import Link from "next/link";
import { Home, Users, Bell, Mail, Settings, Compass, User, Hash, Bookmark, Plus, Sparkles, Feather, CalendarClock, List, Gamepad2, Music, Trophy, BookOpen } from "lucide-react";
import useSWR from "swr";
import AccountSwitcher from "./AccountSwitcher";
import { LogoMark } from "./Logo";
import { ensureSwitchToken } from "@/lib/savedAccounts";
import { getUiModeSpec } from "@/lib/uiModeSpec";
import { useUnread, useNotificationCount } from "@/hooks/useUnread";
import { useMe } from "@/hooks/useSharedData";

const fetcher = (url: string) => fetch(url).then((r) => r.json());

export default function SidebarNav({ uiMode = "hybrid" }: { uiMode?: string }) {
  const { data: session } = useSession();
  const pathname = usePathname();
  // /api/me はここが唯一のポーラー (120秒)。StoriesBar / NotesBar は
  // 同じキーのキャッシュ読み取りのみ (useMeCached)。
  const { data: me } = useMe();
  // サーバー一覧は軽量エンドポイント /api/servers/rail を使う (ServerRail と
  // 同じ SWR キーなので、ServerRail の 5 分ポーリング＋ソケット更新を共有し、
  // このコンポーネントからの追加リクエストは出ない)。全構造を返す
  // /api/servers を 30 秒ごとに叩くのは重いため、ここでは使わない。
  // ここで使うのは servers[0].id (「サーバー」リンクの行き先) だけ。
  const { data: servers } = useSWR(session?.user ? "/api/servers/rail" : null, fetcher, { refreshInterval: 300000 });
  const { unread: msgUnread } = useUnread();
  // 通知バッジは軽量カウント (?count=1) を使う。全件取得はしない。
  // 数え方は一覧と同じ（最新200件・陳腐化除外・いいね/リアクションのグループ化・返信グループの件数合計）。
  const notifCount = useNotificationCount();
  // C-U1: 最後に開いたサーバーを覚えておき、「サーバー」リンクの行き先にする。
  // Team A がチャンネル画面で書き込むキー (xcord:lastServerId) を読む。
  // SSR では localStorage を読まないよう、クライアント側で読んで state に入れる。
  // 初回レンダー時は lastServerId=null のため先頭サーバーへのリンクになり、
  // effect 後に最後に開いたサーバーへのリンクへ切り替わる。
  const [lastServerId, setLastServerId] = useState<string | null>(null);
  useEffect(() => {
    try {
      setLastServerId(localStorage.getItem("xcord:lastServerId"));
    } catch {
      setLastServerId(null);
    }
  }, []);

  useEffect(() => {
    if (!me?.username) return;
    // 2026-11-24 アカウント切り替え修正：cacheCurrentSessionToken は呼ぶたびに
    // トークンを再発行し、他端末の未使用トークンを潰すため、未発行のときだけ
    // 再発行する ensureSwitchToken にする（表示名・アバターの反映は遅れるが、
    // パスワードなし切り替えが壊れるよりまし。ログイン・切り替え時に更新される）。
    ensureSwitchToken({ username: me.username, displayName: me.displayName, avatarUrl: me.avatarUrl });
  }, [me?.username, me?.displayName, me?.avatarUrl]);

  const inServer = pathname?.startsWith("/servers/");
  if (inServer) return null;

  const spec = getUiModeSpec(uiMode);
  const isX = !spec.sidebarWide;           // X モード: 細いサイドバー
  const isDiscord = spec.hideTimelineNav;   // Discord モード: タイムラインナビ非表示
  const profileHref = `/profile/${me?.username || session?.user?.name || ""}`;
  // C-U1: 最後に開いたサーバーが一覧に含まれていればそこへ飛ぶ。
  // 含まれない（抜けた・削除された等）場合は先頭サーバー、サーバーが無ければ発見ページ。
  const serverIds = new Set((servers ?? []).map((s: any) => s.id));
  // 2026-12-08 日次 #24: サーバー一覧の読み込み前は行き先が未確定のため、
  // リンクを無効化する（従来は読み込み完了前だけ /servers/discover へ飛んでいた）。
  const serversLoading = servers === undefined;
  const serverHref = lastServerId && serverIds.has(lastServerId)
    ? `/servers/${lastServerId}`
    : servers?.[0]?.id ? `/servers/${servers[0].id}` : "/servers/discover";
  const totalNotifCount = notifCount;

  return (
    <>
      <aside className={`hidden md:flex flex-col ${isX ? "w-[72px] xl:w-[280px]" : "w-60"} sidebar-shell`}>
        {/* ブランドロゴ */}
        <div className={`sidebar-brand flex items-center ${isX ? "justify-center xl:justify-start px-4 py-3 xl:px-5" : "px-5 py-4"} gap-3`}>
          <LogoMark size={isX ? 36 : 34} rounded="rounded-full" className="shrink-0" />
          <span className={`font-extrabold tracking-tight text-xl text-primary ${isX ? "hidden xl:inline" : ""}`}>
            {isDiscord ? "メッセージ" : "Xcord"}
          </span>
        </div>

        {/* ナビゲーション */}
        <nav aria-label="メインナビゲーション" className={`flex-1 overflow-y-auto ${isX ? "px-2 py-2" : "px-3 py-2"} space-y-0.5`}>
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
            <NavItem href={serverHref} icon={<Hash size={22} />} label="サーバー" active={pathname?.startsWith("/servers")} compact={isX} disabled={serversLoading} />
          )}
          {!isDiscord && (
            <>
              <NavItem href="/bookmarks" icon={<Bookmark size={22} />} label="ブックマーク" active={pathname?.startsWith("/bookmarks")} compact={isX} />
              <NavItem href="/scheduled" icon={<CalendarClock size={22} />} label="予約投稿" active={pathname?.startsWith("/scheduled")} compact={isX} />
              <NavItem href="/lists" icon={<List size={22} />} label="リスト" active={pathname?.startsWith("/lists")} compact={isX} />
              <NavItem href="/games" icon={<Gamepad2 size={22} />} label="ゲーム" active={pathname?.startsWith("/games")} compact={isX} />
              <NavItem href="/tournaments" icon={<Trophy size={22} />} label="トーナメント" active={pathname?.startsWith("/tournaments")} compact={isX} />
              <NavItem href="/music" icon={<Music size={22} />} label="ミュージック" active={pathname?.startsWith("/music")} compact={isX} />
              <NavItem href="/wiki" icon={<BookOpen size={22} />} label="Wiki" active={pathname?.startsWith("/wiki")} compact={isX} />
            </>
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

        {/* アカウントパネル (X風: 押すと切り替えメニューが開く) */}
        <AccountSwitcher me={me} session={session} compact={isX} />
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

type NavItemProps = {
  href: string;
  icon: ReactNode;
  label: string;
  active: boolean;
  badge?: number;
  compact?: boolean;
  // 2026-12-08 日次 #24: 行き先が未確定の間はリンクを無効化する。
  disabled?: boolean;
};

function NavItem({ href, icon, label, active, badge = 0, compact = false, disabled = false }: NavItemProps) {
  const accessibleLabel = badge > 0
    ? `${label}、未読 ${badge > 99 ? "99件以上" : `${badge}件`}`
    : label;

  const inner = (
    <>
      {/* アクティブ左インジケーター(Discordスタイル) */}
      {active && !compact && (
        <span className="absolute left-0 top-2 bottom-2 w-[3px] rounded-full accent-bg animate-scale-in" aria-hidden="true" />
      )}
      <span className={`transition-transform ${active ? "scale-105" : ""}`} aria-hidden="true">{icon}</span>
      <span className={`flex-1 ${compact ? "hidden xl:inline" : ""}`}>{label}</span>
      {badge > 0 && (
        <span aria-hidden="true" className={`bg-red-500 text-white text-[11px] font-bold px-1.5 py-0.5 rounded-full min-w-[18px] text-center ${compact ? "hidden xl:inline-block" : ""}`}>
          {badge > 99 ? "99+" : badge}
        </span>
      )}
      {/* コンパクト時のバッジは右上小丸 */}
      {badge > 0 && compact && (
        <span className="xl:hidden absolute top-1 right-1 w-2 h-2 rounded-full bg-red-500" aria-hidden="true" />
      )}
    </>
  );

  const className = `nav-item relative flex items-center gap-3 px-3 py-2.5 rounded-2xl text-base transition-all
        ${compact ? "justify-center xl:justify-start" : ""}
        ${active
          ? "bg-accent/10 text-primary font-bold"
          : "text-muted font-normal hover:bg-tertiary hover:text-primary"
        }${disabled ? " opacity-50 cursor-wait" : ""}`;

  if (disabled) {
    return (
      <span aria-disabled="true" aria-label={compact ? `${accessibleLabel}（読み込み中）` : undefined} title={compact ? `${label}（読み込み中）` : undefined} className={className}>
        {inner}
      </span>
    );
  }

  return (
    <Link
      href={href}
      aria-current={active ? "page" : undefined}
      aria-label={compact ? accessibleLabel : undefined}
      title={compact ? label : undefined}
      className={className}
    >
      {inner}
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
        <MobileNavItem href="/wiki" active={pathname.startsWith("/wiki")} icon={<BookOpen size={23} />} label="Wiki" />
        <MobileNavItem href={profileHref} active={pathname.startsWith("/profile") || pathname.startsWith("/settings")} icon={<User size={23} />} label="自分" />
      </nav>
    </>
  );
}

type MobileNavItemProps = {
  href: string;
  icon: ReactNode;
  label: string;
  active: boolean;
  badge?: number;
};

function MobileNavItem({ href, icon, label, active, badge = 0 }: MobileNavItemProps) {
  const accessibleLabel = badge > 0
    ? `${label}、未読 ${badge > 99 ? "99件以上" : `${badge}件`}`
    : label;

  return (
    <Link
      href={href}
      aria-current={active ? "page" : undefined}
      aria-label={accessibleLabel}
      className={`mobile-nav-item ${active ? "is-active" : ""}`}
    >
      <span className="mobile-nav-item-pill" aria-hidden="true" />
      <span className="relative inline-flex" aria-hidden="true">
        {icon}
        {badge > 0 && <span className="mobile-nav-badge">{badge > 99 ? "99+" : badge}</span>}
      </span>
      <span className="text-[11px] leading-none font-medium">{label}</span>
    </Link>
  );
}
