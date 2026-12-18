"use client";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { usePathname, useRouter } from "next/navigation";
import { useSession } from "next-auth/react";
import Link from "next/link";
import { Home, Users, Bell, Mail, Settings, Compass, User, Hash, Bookmark, Plus, Sparkles, Feather, CalendarClock, List, Gamepad2, Music, Trophy, BookOpen, Camera, Search, MoreHorizontal, Radio, Download, PanelLeftClose, PanelLeftOpen } from "lucide-react";
import useSWR from "swr";
import AccountSwitcher from "./AccountSwitcher";
import { LogoMark } from "./Logo";
import { ensureSwitchToken } from "@/lib/savedAccounts";
import { getUiModeSpec } from "@/lib/uiModeSpec";
import { useUnread, useNotificationCount } from "@/hooks/useUnread";
import { useMe } from "@/hooks/useSharedData";
import { registerEsc } from "@/lib/escStack";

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
  // 2026-12-15: ライブ配信の入口がナビに無く到達できなかったため追加。
  // 配信中件数は軽量カウントAPIを60秒間隔で取得しバッジ表示する。
  const { data: liveCountData } = useSWR(session?.user ? "/api/live/count" : null, fetcher, { refreshInterval: 60000 });
  const liveCount = typeof liveCountData?.count === "number" ? liveCountData.count : 0;
  // 実行中の大会があれば、トーナメント入口にも開催中状態を表示する。
  const { data: tournamentStatusData } = useSWR(session?.user ? "/api/tournaments?status=running&limit=1" : null, fetcher, { refreshInterval: 60000 });
  const hasRunningTournaments = typeof tournamentStatusData?.total === "number" && tournamentStatusData.total > 0;
  // C-U1: 最後に開いたサーバーを覚えておき、「サーバー」リンクの行き先にする。
  // Team A がチャンネル画面で書き込むキー (xcord:lastServerId) を読む。
  // SSR では localStorage を読まないよう、クライアント側で読んで state に入れる。
  // 初回レンダー時は lastServerId=null のため先頭サーバーへのリンクになり、
  // effect 後に最後に開いたサーバーへのリンクへ切り替わる。
  const [collapsed, setCollapsed] = useState(false);
  useEffect(() => {
    try { setCollapsed(localStorage.getItem("xcord:sidebar:collapsed") === "true"); } catch { /* storage is optional */ }
  }, []);
  const toggleSidebar = () => setCollapsed((previous) => {
    const next = !previous;
    try { localStorage.setItem("xcord:sidebar:collapsed", String(next)); } catch { /* storage is optional */ }
    return next;
  });
  const [lastServerId, setLastServerId] = useState<string | null>(null);
  useEffect(() => {
    try {
      setLastServerId(localStorage.getItem("xcord:lastServerId"));
    } catch {
      setLastServerId(null);
    }
    // 2026-12-13 日次 #低d: 同一セッション内で別サーバーを開いて
    // 戻ってきても「サーバー」リンクが古い行き先を指し続けないよう、
    // 画面遷移のたびに読み直す (書き込みはチャンネル画面側)。
  }, [pathname]);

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
  // セッションの name はユーザー名変更後も古い名前のまま残ることがあるため、
  // プロフィールへのリンクはユーザー名なしの /profile に統一する。
  // /profile はサーバー側でログイン中のユーザーの username を DB から引いて
  // /profile/<username> へ転送する（名前が空・古くても「見つかりません」にならない）。
  const profileHref = "/profile";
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
      <aside data-collapsed={collapsed} className={`hidden md:flex flex-col ${isX ? "w-[72px] xl:w-[280px]" : "w-60"} sidebar-shell`}>
        {/* ブランドロゴ */}
        <div className={`sidebar-brand flex items-center ${isX ? "justify-center xl:justify-start px-4 py-3 xl:px-5" : "px-5 py-4"} gap-3`}>
          <LogoMark size={isX ? 36 : 34} rounded="rounded-full" className="shrink-0" />
          <span className={`font-extrabold tracking-tight text-xl text-primary ${isX ? "hidden xl:inline" : ""}`}>
            {isDiscord ? "メッセージ" : "Xcord"}
          </span>
        </div>

        <button type="button" className="sidebar-collapse-toggle" onClick={toggleSidebar} aria-label={collapsed ? "サイドバーを展開" : "サイドバーを折りたたむ"} aria-expanded={!collapsed} title={collapsed ? "サイドバーを展開" : "サイドバーを折りたたむ"}>
          {collapsed ? <PanelLeftOpen size={18} /> : <PanelLeftClose size={18} />}
          <span>折りたたむ</span>
        </button>

        {/* ナビゲーション */}
        <nav aria-label="メインナビゲーション" className={`flex-1 overflow-y-auto ${isX ? "px-2 py-2" : "px-3 py-2"} space-y-0.5`}>
          {/* 2026-12-17 並び替え最適化: 毎日使うもの・気づいてほしいものを上へ。
              ホーム→通知→メッセージ→ライブ（配信中は赤LIVEバッジ）→ゲーム→
              ミュージック→今ログ→フレンド→話題→検索 の順。頻度の低いものは
              区切り線の下へ。話題（/explore）と検索（クイック切替）の重複感を
              なくすため「話題を検索」は「話題」に短縮（機能は不変）。 */}
          {!isDiscord && (
            <NavItem href="/home" icon={<Home size={22} />} label="ホーム" active={pathname === "/home"} compact={isX} />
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
          {/* ライブは全モードで上位に置く。配信中は赤いLIVEバッジ＋点滅ドットで
              一目で気づけるようにする（件数は既存の軽量API 60秒間隔のまま）。 */}
          <NavItem
            href="/live"
            icon={<Radio size={22} className={liveCount > 0 ? "text-red-500" : undefined} />}
            label="ライブ"
            active={pathname?.startsWith("/live")}
            badge={liveCount}
            live
            compact={isX}
          />
          {!isDiscord && (
            <>
              <NavItem href="/games" icon={<Gamepad2 size={22} />} label="ゲーム" active={pathname?.startsWith("/games")} compact={isX} />
              <NavItem href="/music" icon={<Music size={22} />} label="ミュージック" active={pathname?.startsWith("/music")} compact={isX} />
              <NavItem href="/log" icon={<Camera size={22} />} label="今ログ" active={pathname?.startsWith("/log")} compact={isX} />
            </>
          )}
          <NavItem href="/friends" icon={<Users size={22} />} label="フレンド" active={pathname?.startsWith("/friends")} compact={isX} />
          {!isDiscord && (
            <NavItem href="/explore" icon={<Compass size={22} />} label="話題" active={pathname?.startsWith("/explore")} compact={isX} />
          )}
          {/* O-1/I-1: クイック切替 (Ctrl+K) の画面上の入口。 */}
          <NavItem
            onClick={() => window.dispatchEvent(new CustomEvent("app:quickswitcher-open"))}
            icon={<Search size={22} />}
            label="検索"
            active={false}
            compact={isX}
          />
          {isX && (
            <NavItem href={serverHref} icon={<Hash size={22} />} label="サーバー" active={pathname?.startsWith("/servers")} compact={isX} disabled={serversLoading} />
          )}
          {!isDiscord && (
            <>
              <div className="my-2 border-t border-app" aria-hidden="true" />
              <NavItem href="/tournaments" icon={<Trophy size={22} />} label="トーナメント" active={pathname?.startsWith("/tournaments")} compact={isX} statusBadge={hasRunningTournaments ? "開催中" : undefined} />
              <NavItem href="/bookmarks" icon={<Bookmark size={22} />} label="ブックマーク" active={pathname?.startsWith("/bookmarks")} compact={isX} />
              <NavItem href="/lists" icon={<List size={22} />} label="リスト" active={pathname?.startsWith("/lists")} compact={isX} />
              <NavItem href="/scheduled" icon={<CalendarClock size={22} />} label="予約投稿" active={pathname?.startsWith("/scheduled")} compact={isX} />
              <NavItem href="/download" icon={<Download size={22} />} label="ダウンロード" active={pathname?.startsWith("/download")} compact={isX} />
              <NavItem href="/wiki" icon={<BookOpen size={22} />} label="Wiki" active={pathname?.startsWith("/wiki")} compact={isX} />
            </>
          )}
          <NavItem href="/studio" icon={<Sparkles size={22} />} label="AI Studio" active={pathname?.startsWith("/studio")} compact={isX} />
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
        me={me}
        session={session}
        profileHref={profileHref}
        serverHref={serverHref}
        pathname={pathname || ""}
        notificationCount={totalNotifCount}
        messageCount={msgUnread.messageTotal}
        liveCount={liveCount}
        hasRunningTournaments={hasRunningTournaments}
      />
    </>
  );
}

type NavItemProps = {
  href?: string;
  // O-1/I-1: 遷移ではなく操作 (クイック切替を開く等) のときはボタンとして描画する。
  onClick?: () => void;
  icon: ReactNode;
  label: string;
  active: boolean;
  badge?: number;
  statusBadge?: string;
  // ライブ専用: badgeは未読数ではなく配信中件数。赤LIVEバッジで表示する。
  live?: boolean;
  compact?: boolean;
  // 2026-12-08 日次 #24: 行き先が未確定の間はリンクを無効化する。
  disabled?: boolean;
};

function NavItem({ href, onClick, icon, label, active, badge = 0, statusBadge, live = false, compact = false, disabled = false }: NavItemProps) {
  const router = useRouter();
  const prefetchTarget = () => { if (href) { try { router.prefetch(href); } catch { /* navigation remains available */ } } };
  const accessibleLabel = statusBadge
    ? `${label}、${statusBadge}`
    : badge > 0
    ? live
      ? `${label}、配信中 ${badge}件`
      : `${label}、未読 ${badge > 99 ? "99件以上" : `${badge}件`}`
    : label;

  const inner = (
    <>
      {/* アクティブ左インジケーター(Discordスタイル) */}
      {active && !compact && (
        <span className="absolute left-0 top-2 bottom-2 w-[3px] rounded-full accent-bg animate-scale-in" aria-hidden="true" />
      )}
      <span className={`transition-transform ${active ? "scale-105" : ""}`} aria-hidden="true">{icon}</span>
      <span className={`sidebar-nav-label flex-1 ${compact ? "hidden xl:inline" : ""}`}>{label}</span>
      {statusBadge && (
        <span aria-hidden="true" className={`sidebar-nav-count inline-flex items-center rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-bold text-emerald-500 ${compact ? "hidden xl:inline-flex" : ""}`}>
          {statusBadge}
        </span>
      )}
      {badge > 0 && live && (
        <span aria-hidden="true" className={`sidebar-nav-count inline-flex items-center gap-1 bg-red-600 text-white text-[11px] font-extrabold tracking-wide px-1.5 py-0.5 rounded ${compact ? "hidden xl:inline-flex" : ""}`}>
          <span className="w-1.5 h-1.5 rounded-full bg-white animate-pulse" />
          LIVE{badge > 1 ? ` ${badge}` : ""}
        </span>
      )}
      {badge > 0 && !live && (
        <span aria-hidden="true" className={`sidebar-nav-count bg-red-500 text-white text-[11px] font-bold px-1.5 py-0.5 rounded-full min-w-[18px] text-center ${compact ? "hidden xl:inline-block" : ""}`}>
          {badge > 99 ? "99+" : badge}
        </span>
      )}
      {/* コンパクト時のバッジは右上小丸 */}
      {badge > 0 && compact && (
        <span className={`xl:hidden absolute top-1 right-1 w-2 h-2 rounded-full bg-red-500 ${live ? "animate-pulse" : ""}`} aria-hidden="true" />
      )}
      {statusBadge && compact && (
        <span className="xl:hidden absolute top-1 right-1 w-2 h-2 rounded-full bg-emerald-500" aria-hidden="true" />
      )}
    </>
  );

  const className = `nav-item relative flex items-center gap-3 px-3 py-2.5 rounded-2xl text-base transition-all
        ${compact ? "justify-center xl:justify-start" : ""}
        ${active
          ? "bg-accent/10 text-primary font-bold"
          : live && badge > 0
            ? "text-primary font-semibold hover:bg-red-500/10"
            : "text-muted font-normal hover:bg-tertiary hover:text-primary"
        }${disabled ? " opacity-50 cursor-wait" : ""}`;

  if (disabled) {
    return (
      <span aria-disabled="true" aria-label={compact ? `${accessibleLabel}（読み込み中）` : undefined} title={compact ? `${label}（読み込み中）` : undefined} className={className}>
        {inner}
      </span>
    );
  }

  if (onClick) {
    return (
      <button
        type="button"
        onClick={onClick}
        aria-label={accessibleLabel}
        title={label}
        className={className}
      >
        {inner}
      </button>
    );
  }

  return (
    <Link
      prefetch={false}
      href={href!}
      onMouseEnter={prefetchTarget}
      onFocus={prefetchTarget}
      onTouchStart={prefetchTarget}
      aria-current={active ? "page" : undefined}
      aria-label={accessibleLabel}
      title={label}
      className={className}
    >
      {inner}
    </Link>
  );
}

// U-02: モバイル用「もっと見る」メニューに集約する行き先。
// 下部ナビは 6 項目のまま (U-01 の 6 列と衝突させないため増やさない)。
// Wiki は下部ナビのタブからここへ移設する。
const MORE_MENU_LINKS = [
  { href: "/games", label: "ゲーム", icon: <Gamepad2 size={18} /> },
  { href: "/music", label: "ミュージック", icon: <Music size={18} /> },
  { href: "/log", label: "今ログ", icon: <Camera size={18} /> },
  { href: "/friends", label: "フレンド", icon: <Users size={18} /> },
  { href: "/explore", label: "話題", icon: <Compass size={18} /> },
  { href: "/tournaments", label: "トーナメント", icon: <Trophy size={18} /> },
  { href: "/bookmarks", label: "ブックマーク", icon: <Bookmark size={18} /> },
  { href: "/lists", label: "リスト", icon: <List size={18} /> },
  { href: "/scheduled", label: "予約投稿", icon: <CalendarClock size={18} /> },
  { href: "/download", label: "ダウンロード", icon: <Download size={18} /> },
  { href: "/wiki", label: "Wiki", icon: <BookOpen size={18} /> },
  { href: "/studio", label: "AI Studio", icon: <Sparkles size={18} /> },
];

function MobileNav({ me, session, pathname, profileHref, serverHref, notificationCount, messageCount = 0, liveCount = 0, hasRunningTournaments = false }: {
  me: any;
  session: any;
  pathname: string;
  profileHref: string;
  serverHref: string;
  notificationCount: number;
  messageCount?: number;
  liveCount?: number;
  hasRunningTournaments?: boolean;
}) {
  const router = useRouter();
  const prefetchTarget = (href: string) => { try { router.prefetch(href); } catch { /* navigation remains available */ } };
  // U-02/O-1: X の「もっと見る」に相当するモバイル用メニュー。
  const [moreOpen, setMoreOpen] = useState(false);
  useEffect(() => {
    if (!moreOpen) return;
    return registerEsc({
      id: "mobile-more-menu",
      priority: 60,
      close: () => {
        setMoreOpen(false);
        return true;
      },
    });
  }, [moreOpen]);

  // 「自分」タブの長押しで開くアカウント切り替えシート (Xと同じ操作)。
  const [accountSheetOpen, setAccountSheetOpen] = useState(false);
  useEffect(() => {
    if (!accountSheetOpen) return;
    return registerEsc({
      id: "mobile-account-sheet",
      priority: 61,
      close: () => {
        setAccountSheetOpen(false);
        return true;
      },
    });
  }, [accountSheetOpen]);

  const inChannelDetail = /^\/servers\/[^/]+\/channels\//.test(pathname);
  const inDmOrGroupChat = /^\/dm\/[^/]+$/.test(pathname) || /^\/groups\/[^/]+$/.test(pathname);
  if (inChannelDetail || inDmOrGroupChat) return null;

  // U-02: メニュー行き先のいずれかにいるとき「もっと見る」タブをアクティブ表示にする。
  const moreActive = MORE_MENU_LINKS.some((item) => pathname.startsWith(item.href));

  return (
    <>
      {/* U-03: X と同じく MobileNav が描画される全ページで常駐させる。
          チャンネル詳細・DM/グループ個別画面では MobileNav 自体が上で null を
          返すため FAB も出ず、チャット入力欄と重ならない。 */}
      <button
        type="button"
        onClick={() => window.dispatchEvent(new CustomEvent("app:compose-open"))}
        className="mobile-compose-fab md:hidden press-scale"
        aria-label="投稿する"
      >
        <Plus size={24} strokeWidth={2.5} />
      </button>
      <nav className="mobile-nav md:hidden" aria-label="モバイルナビゲーション">
        <MobileNavItem href="/home" active={pathname === "/home"} icon={<Home size={23} />} label="ホーム" />
        <MobileNavItem href="/live" active={pathname.startsWith("/live")} icon={<Radio size={23} className={liveCount > 0 ? "text-red-500" : undefined} />} label="ライブ" badge={liveCount} live />
        <MobileNavItem href="/notifications" active={pathname.startsWith("/notifications")} icon={<Bell size={23} />} label="通知" badge={notificationCount} />
        <MobileNavItem href="/dm" active={pathname.startsWith("/dm") || pathname.startsWith("/groups")} icon={<Mail size={23} />} label="DM" badge={messageCount} />
        <MobileNavButton
          active={moreActive}
          icon={<MoreHorizontal size={23} />}
          label="もっと見る"
          ariaExpanded={moreOpen}
          onClick={() => setMoreOpen((o) => !o)}
        />
        <MobileNavItem
          href={profileHref}
          active={pathname.startsWith("/profile") || pathname.startsWith("/settings")}
          icon={<User size={23} />}
          label="自分"
          longPressHint="長押しでアカウントを切り替え"
          onLongPress={() => { setMoreOpen(false); setAccountSheetOpen(true); }}
        />
      </nav>
      {accountSheetOpen && (
        <div className="fixed inset-0 z-[70] md:hidden" role="dialog" aria-modal="true" aria-label="アカウントを切り替える">
          <div className="modal-overlay absolute inset-0" onClick={() => setAccountSheetOpen(false)} aria-hidden="true" />
          <div className="dropdown-menu absolute inset-x-3 bottom-3 max-h-[calc(100dvh-2rem)] !overflow-y-auto overscroll-contain">
            <AccountSwitcher me={me} session={session} compact={false} inline onNavigate={() => setAccountSheetOpen(false)} />
          </div>
        </div>
      )}
      {moreOpen && (
        <div className="fixed inset-0 z-[70] md:hidden" role="dialog" aria-modal="true" aria-label="もっと見る">
          <div className="modal-overlay absolute inset-0" onClick={() => setMoreOpen(false)} aria-hidden="true" />
          <div className="dropdown-menu absolute inset-x-3 bottom-3 max-h-[calc(100dvh-2rem)] !overflow-y-auto overscroll-contain">
            {/* アカウント切り替え・追加・サブ垢作成 (従来はPCのサイドバーにしか無く、
                スマホでは設定画面まで行かないと切り替えられなかった)。 */}
            <div className="border-b border-app mb-1 pb-1">
              <AccountSwitcher me={me} session={session} compact={false} inline onNavigate={() => setMoreOpen(false)} />
            </div>
            {/* O-1/I-1: クイック切替 (Ctrl+K) の画面上の入口。 */}
            <button
              type="button"
              onClick={() => {
                setMoreOpen(false);
                window.dispatchEvent(new CustomEvent("app:quickswitcher-open"));
              }}
            >
              <Search size={18} />
              <span>検索</span>
              <kbd className="ml-auto text-[11px] text-muted border border-app rounded px-1.5 py-0.5">Ctrl K</kbd>
            </button>
            {MORE_MENU_LINKS.map((item) => {
              const tournamentActive = item.href === "/tournaments" && hasRunningTournaments;
              return (
                <Link prefetch={false} key={item.href} href={item.href}
                  onMouseEnter={() => prefetchTarget(item.href)}
                  onFocus={() => prefetchTarget(item.href)}
                  onTouchStart={() => prefetchTarget(item.href)}
                  onClick={() => setMoreOpen(false)}
                  aria-label={tournamentActive ? `${item.label}、開催中` : undefined}>
                  {item.icon}
                  <span>{item.label}</span>
                  {tournamentActive && <span aria-hidden="true" className="ml-auto rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-bold text-emerald-500">開催中</span>}
                </Link>
              );
            })}
          </div>
        </div>
      )}
    </>
  );
}

type MobileNavButtonProps = {
  icon: ReactNode;
  label: string;
  active: boolean;
  ariaExpanded: boolean;
  onClick: () => void;
};

// 下部ナビのボタン版 (MobileNavItem と同じ見た目・タップ領域)。
function MobileNavButton({ icon, label, active, ariaExpanded, onClick }: MobileNavButtonProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-expanded={ariaExpanded}
      aria-haspopup="dialog"
      aria-label={label}
      className={`mobile-nav-item ${active ? "is-active" : ""}`}
    >
      <span className="mobile-nav-item-pill" aria-hidden="true" />
      <span className="relative inline-flex" aria-hidden="true">{icon}</span>
      <span className="text-[11px] leading-none font-medium">{label}</span>
    </button>
  );
}

type MobileNavItemProps = {
  href: string;
  icon: ReactNode;
  label: string;
  active: boolean;
  badge?: number;
  live?: boolean;
  /** 長押し (0.45秒) で呼ばれる。指定すると、長押し後の離した指では遷移しない。 */
  onLongPress?: () => void;
  longPressHint?: string;
};

function MobileNavItem({ href, icon, label, active, badge = 0, live = false, onLongPress, longPressHint }: MobileNavItemProps) {
  const router = useRouter();
  const prefetchTarget = () => { try { router.prefetch(href); } catch { /* navigation remains available */ } };
  const baseLabel = badge > 0
    ? live
      ? `${label}、配信中 ${badge}件`
      : `${label}、未読 ${badge > 99 ? "99件以上" : `${badge}件`}`
    : label;
  const accessibleLabel = longPressHint ? `${baseLabel}。${longPressHint}` : baseLabel;

  // 長押し判定。長押しが発火したら、そのあとの click (指を離した時の遷移) は止める。
  const timerRef = useRef<number | null>(null);
  const firedRef = useRef(false);
  const clearTimer = () => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  };
  useEffect(() => clearTimer, []);
  const longPressProps = onLongPress
    ? {
        onPointerDown: (e: React.PointerEvent) => {
          if (e.pointerType === "mouse" && e.button !== 0) return;
          firedRef.current = false;
          clearTimer();
          timerRef.current = window.setTimeout(() => {
            timerRef.current = null;
            firedRef.current = true;
            try { navigator.vibrate?.(12); } catch { /* 非対応端末は無視 */ }
            onLongPress();
          }, 450);
        },
        onPointerUp: clearTimer,
        onPointerLeave: clearTimer,
        onPointerCancel: clearTimer,
        // 長押しで出る OS のリンクメニュー・プレビューを抑える。
        onContextMenu: (e: React.MouseEvent) => e.preventDefault(),
        onClick: (e: React.MouseEvent) => {
          if (firedRef.current) {
            e.preventDefault();
            firedRef.current = false;
          }
        },
        style: { WebkitTouchCallout: "none", WebkitUserSelect: "none", userSelect: "none" } as React.CSSProperties,
      }
    : {};

  return (
    <Link
      prefetch={false}
      href={href}
      onMouseEnter={prefetchTarget}
      onFocus={prefetchTarget}
      onTouchStart={prefetchTarget}
      aria-current={active ? "page" : undefined}
      aria-label={accessibleLabel}
      title={longPressHint}
      className={`mobile-nav-item ${active ? "is-active" : ""}`}
      {...longPressProps}
    >
      <span className="mobile-nav-item-pill" aria-hidden="true" />
      <span className="relative inline-flex" aria-hidden="true">
        {icon}
        {badge > 0 && (
          <span className={`mobile-nav-badge ${live ? "animate-pulse" : ""}`} style={live ? { fontSize: 9, letterSpacing: "0.04em", padding: "0 5px" } : undefined}>
            {live ? "LIVE" : badge > 99 ? "99+" : badge}
          </span>
        )}
      </span>
      <span className="text-[11px] leading-none font-medium">{label}</span>
    </Link>
  );
}
