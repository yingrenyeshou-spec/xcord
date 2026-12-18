"use client";
import Link from "next/link";
import useSWR from "swr";
import { usePathname } from "next/navigation";
import { Home, Plus, Mail, Bell, Compass, ArrowUp, ArrowDown, FolderPlus, ListOrdered, Trash2, X, MessagesSquare, CheckCheck, BellOff, UserPlus, LogOut, Check } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { getUiModeSpec } from "@/lib/uiModeSpec";
import { getSocket } from "@/lib/socket";
import { useUnread, useNotificationCount } from "@/hooks/useUnread";
import { useReadStates } from "@/hooks/useSharedData";
import dynamic from "next/dynamic";

// PERF-1207-A: サーバー作成・招待モーダルはクリックされるまで読まない。
// 従来は静的 import のため (main) レイアウトの共有チャンクに入っていた。
// チャンネル画面は既に ServerInviteModal を dynamic にしている (前例あり)。
const CreateServerModal = dynamic(() => import("@/components/CreateServerModal"), { ssr: false });
const ServerInviteModal = dynamic(() => import("@/components/ServerInviteModal"), { ssr: false });
import Tooltip from "@/components/Tooltip";
import { useSession } from "next-auth/react";
import {isAllowedPostImageUrl, optimizedImageUrl} from "@/lib/imagekitUrl";

const fetcher = async (url: string) => {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
};

// C-A1 (2026-11-27): アイコン無しサーバーの背景色パレット。サーバー名の
// ハッシュで1色に固定する（名前が変わらない限り色も変わらない）。
// 選択中は従来どおり accent-bg にするので、ここは未選択時の色だけを決める。
const SERVER_COLOR_PALETTE = [
  "bg-red-500",
  "bg-orange-500",
  "bg-amber-500",
  "bg-lime-600",
  "bg-green-500",
  "bg-teal-500",
  "bg-cyan-600",
  "bg-sky-500",
  "bg-blue-500",
  "bg-indigo-500",
  "bg-violet-500",
  "bg-pink-500",
];
const serverColorClass = (name: string) => {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) | 0;
  return SERVER_COLOR_PALETTE[Math.abs(h) % SERVER_COLOR_PALETTE.length];
};

export default function ServerRail({ uiMode = "hybrid" }: { uiMode?: string }) {
  const spec = getUiModeSpec(uiMode);
  // レール表示は軽量エンドポイント /api/servers/rail を使う（全サーバー構造を返す
  // /api/servers ではない）。変更はソケット (server:list-changed / connect) で即時
  // 反映されるので、ポーリングは取りこぼし対策の保険として5分間隔にする。
  const { data: servers, mutate } = useSWR("/api/servers/rail", fetcher, { refreshInterval: 300000 });
  const { data: folders, mutate: mutateFolders } = useSWR("/api/server-folders", fetcher);
  const [showOrder, setShowOrder] = useState(false);
  const [folderName, setFolderName] = useState("");
  const [orderError, setOrderError] = useState<string | null>(null);
  // read-states からサーバーごとの未読/メンション件数を取得(DIscord式の赤丸数字)
  // ソケット(unread:changed)で即時更新されるので、ポーリングは取りこぼし対策の保険として長めにする
  // /api/read-states はここが唯一のポーラー。MobileServerStrip はキャッシュ読み取りのみ。
  const { data: rs, mutate: mutateRs } = useReadStates();
  const { unread: msgUnread } = useUnread();
  const notifCount = useNotificationCount();
  const pathname = usePathname();
  const router = useRouter();
  const [showCreate, setShowCreate] = useState(false);
  // B班 2026-11-24: 切り替えの体感遅延を減らす楽観表示。クリック直後に
  // 選択状態を付けておき、pathname が変わったら本物の選択状態に譲る。
  const [pendingServerId, setPendingServerId] = useState<string | null>(null);
  useEffect(() => { setPendingServerId(null); }, [pathname]);
  const { data: session } = useSession();
  const meId = (session?.user as any)?.id;
  // サーバーアイコンの右クリックメニュー（Discord式）と招待モーダル。
  const [serverMenu, setServerMenu] = useState<{ x: number; y: number; server: any } | null>(null);
  const [inviteServerId, setInviteServerId] = useState<string | null>(null);
  // U-10: DM 一覧と同型の長押し (500ms) でサーバーメニューを開く。
  // タッチ端末には右クリックが無いため、長押しが唯一の入口になる。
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
  // 折りたたんだフォルダ (Discord式のフォルダアイコン)。localStorage に保存する。
  const [collapsedFolders, setCollapsedFolders] = useState<Set<string>>(() => {
    try {
      const raw = typeof window !== "undefined" ? localStorage.getItem("xcord.collapsedFolders") : null;
      return new Set(raw ? JSON.parse(raw) : []);
    } catch { return new Set<string>(); }
  });
  const toggleFolder = (folderId: string) => {
    setCollapsedFolders((prev) => {
      const next = new Set(prev);
      if (next.has(folderId)) next.delete(folderId); else next.add(folderId);
      try { localStorage.setItem("xcord.collapsedFolders", JSON.stringify([...next])); } catch {}
      return next;
    });
  };

  useEffect(() => {
    if (!serverMenu) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setServerMenu(null); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [serverMenu]);

  const serverNotifyLevel = (serverId: string) =>
    (rs?.mutes?.servers || []).find((m: any) => m.serverId === serverId)?.notifyLevel || "all";
  const markServerRead = async (serverId: string) => {
    await fetch("/api/read-states", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ serverId }) }).catch(() => {});
    void mutateRs();
  };
  // D3: Ctrl+Alt+↑↓ サーバー移動 / Shift+Esc サーバー既読化の受け手。
  // 表示順はレールと同じ（未分類 → フォルダ作成順）で、ref に最新を保持する。
  const serverOrderRef = useRef<string[]>([]);
  useEffect(() => {
    const folderList: any[] = Array.isArray(folders) ? folders : [];
    const ordered: any[] = Array.isArray(servers) ? servers : [];
    // 2026-12-15 日次 #16: フォルダ取得が遅い/失敗した間、未知 folderId の
    // サーバーがどこにも入らず消えていた。未分類に寄せる (表示側も同じ)。
    const knownFolderIds = new Set(folderList.map((f: any) => f.id));
    serverOrderRef.current = [
      ...ordered.filter((s: any) => !s.folderId || !knownFolderIds.has(s.folderId)).map((s: any) => s.id),
      ...folderList.flatMap((f: any) => ordered.filter((s: any) => s.folderId === f.id).map((s: any) => s.id)),
    ];
  });
  useEffect(() => {
    const onServerNav = (ev: Event) => {
      const dir = (ev as CustomEvent).detail?.dir ?? 1;
      const order = serverOrderRef.current;
      if (!order.length) return;
      const cur = pathname?.match(/^\/servers\/([^/]+)/)?.[1];
      const i = order.indexOf(cur);
      const next = i < 0 ? (dir > 0 ? order[0] : order[order.length - 1]) : order[(i + dir + order.length) % order.length];
      if (next && next !== cur) router.push(`/servers/${next}`);
    };
    const onMarkServerRead = () => {
      const cur = pathname?.match(/^\/servers\/([^/]+)/)?.[1];
      if (cur) void markServerRead(cur);
    };
    window.addEventListener("app:server-nav", onServerNav);
    window.addEventListener("app:mark-server-read", onMarkServerRead);
    return () => {
      window.removeEventListener("app:server-nav", onServerNav);
      window.removeEventListener("app:mark-server-read", onMarkServerRead);
    };
    // markServerRead は fetch + mutateRs だけの安定した関数として扱う。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pathname, router]);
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

  useEffect(() => {
    const socket = getSocket();
    const refresh = () => { void mutate(); };
    // キックされた・サーバーが削除された場合、そのサーバーを開いたままだとエラー画面になるので一覧へ戻す
    const onListChanged = (payload: any) => {
      void mutate();
      if ((payload?.action === "removed" || payload?.action === "deleted") && payload?.serverId
        && window.location.pathname.startsWith(`/servers/${payload.serverId}`)) {
        router.replace("/dm");
      }
    };
    socket.on("server:list-changed", onListChanged);
    socket.on("connect", refresh);
    if (socket.connected) refresh();
    return () => {
      socket.off("server:list-changed", onListChanged);
      socket.off("connect", refresh);
    };
  }, [mutate, router]);


  // サーバーID → { count, mentions } のマップ
  const serverUnread = new Map<string, { count: number; mentions: number }>();
  for (const s of rs?.servers || []) {
    serverUnread.set(s.serverId, { count: s.count || 0, mentions: s.mentions || 0 });
  }
  // ミュート中のサーバー（アイコンをグレー表示する）。
  const mutedServerIds = new Set((rs?.mutes?.servers || []).filter((s: any) => s.muted).map((s: any) => s.serverId));

  const inServer = !!pathname?.startsWith("/servers");
  // モバイルでチャンネル詳細(=/servers/[id]/channels/...)を開いている時は、
  // チャット本文の横幅を優先してサーバーレールを隠す。
  // ただしチャンネル一覧ドロワーを開いている間だけは CSS 側で再表示し、
  // Discord 風に「サーバー一覧 + チャンネル一覧」を同時に見せる。
  const inChannelDetail = !!pathname?.match(/^\/servers\/[^/]+\/channels\//);

  if (!spec.showServerRailAlways && !inServer) return null;

  // /api/servers/rail・/api/server-folders は 401 などで { error } を返す
  // ことがある。SWR の data にそのまま入ると .filter/.map が
  // 「b.map is not a function」で落ちるため、配列でなければ空扱いにする
  // （fetcher が非 OK を throw するので通常は到達しない）。
  const orderedServers: any[] = Array.isArray(servers) ? servers : [];
  // P2-4: フォルダごとにグループ化して表示する (未分類が先頭、その後にフォルダを
  // 作成順で)。並び順は API 側で position 昇順に揃えてある。
  const folderList: any[] = Array.isArray(folders) ? folders : [];
  // 2026-12-15 日次 #16: 未知 folderId (フォルダ取得遅延/失敗・削除済み) の
  // サーバーは未分類セクションに出す。取得が済めば本来のフォルダへ移る。
  const knownFolderIds = new Set(folderList.map((f: any) => f.id));
  const sections: { folderId: string | null; label: string | null; items: any[] }[] = [
    { folderId: null, label: null, items: orderedServers.filter((s: any) => !s.folderId || !knownFolderIds.has(s.folderId)) },
    ...folderList.map((f: any) => ({
      folderId: f.id,
      label: f.name,
      items: orderedServers.filter((s: any) => s.folderId === f.id),
    })),
  ].filter((sec) => sec.items.length > 0 || sec.folderId !== null);

  // P2-4: 並び替え (↑↓ボタンで隣と入れ替え)。ドラッグ&ドロップではなく
  // ボタン方式にした: レールは 56px 幅でドラッグ操作が誤爆しやすく、
  // タッチ環境での実装リスクが高いため。挙動は PATCH /api/servers/order と同じ。
  // 入れ替えは同じフォルダ内でのみ行う (レールはフォルダごとに表示されるため、
  // 別フォルダのサーバーと交換しても表示が変わらず「効かない」ように見える)。
  const moveServer = async (serverId: string, dir: -1 | 1) => {
    const group = sections.find((sec) => sec.items.some((s: any) => s.id === serverId));
    if (!group) return;
    const groupIds = group.items.map((s: any) => s.id);
    const i = groupIds.indexOf(serverId);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= groupIds.length) return;
    const next = orderedServers.map((s: any) => s.id);
    const a = next.indexOf(serverId);
    const b = next.indexOf(groupIds[j]);
    [next[a], next[b]] = [next[b], next[a]];
    setOrderError(null);
    await mutate(next.map((id) => orderedServers.find((s: any) => s.id === id)), false);
    const res = await fetch("/api/servers/order", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ order: next }),
    });
    if (!res.ok) {
      setOrderError("並び替えに失敗しました");
      await mutate();
    }
  };

  const assignFolder = async (serverId: string, folderId: string | null) => {
    setOrderError(null);
    const res = await fetch(`/api/servers/${serverId}/folder`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ folderId }),
    });
    if (!res.ok) setOrderError("フォルダの変更に失敗しました");
    await mutate();
    await mutateFolders();
  };

  const createFolder = async () => {
    const name = folderName.trim();
    if (!name) return;
    setOrderError(null);
    const res = await fetch("/api/server-folders", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name }),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      setOrderError(data.error || "フォルダの作成に失敗しました");
      return;
    }
    setFolderName("");
    await mutateFolders();
  };

  const deleteFolder = async (folderId: string, name: string) => {
    if (!confirm(`フォルダ「${name}」を削除しますか? 中のサーバーは未分類に戻ります。`)) return;
    const res = await fetch(`/api/server-folders/${folderId}`, { method: "DELETE" });
    if (!res.ok) setOrderError("フォルダの削除に失敗しました");
    await mutateFolders();
    await mutate();
  };

  const renderServerIcon = (s: any) => {
    const unread = serverUnread.get(s.id) || { count: 0, mentions: 0 };
    const isMuted = mutedServerIds.has(s.id);
    // Discord式: 新着は左側インジケーター、メンションは赤い数字バッジで表示
    const hasUnread = unread.count > 0;
    const mentionCount = unread.mentions;
    // B班 2026-11-24: 選択は pathname が基本だが、遷移中の1フレームは
    // クリックした側を先に光らせる（pendingServerId は pathname 変化で消える）。
    const isActive = !!pathname?.startsWith(`/servers/${s.id}`) || pendingServerId === s.id;
    // B班 2026-11-24: サーバーを開くときは前回開いていたテキストチャンネルへ
    // 直行する（/servers/[id] の LoadingScreen → リダイレクトの2段ホップを
    // 省いてちらつきを減らす）。保存が無い/消えたチャンネルの場合は
    // チャンネル画面側が /servers/[id] へ戻して先頭チャンネルへ振り分ける。
    let href = `/servers/${s.id}`;
    try {
      const last = typeof window !== "undefined" ? localStorage.getItem(`lastChannel:${s.id}`) : null;
      if (last) href = `/servers/${s.id}/channels/${last}`;
    } catch {}
    // C-A1: アイコン無しサーバーはサーバー名から決まる固定の背景色にする。
    // アイコン有りサーバーは従来どおり（bg-secondary / 画像そのまま）。
    // 選択中は従来どおり accent-bg（色は選択状態に譲る）。
    const hasIcon = !!(s.iconUrl && isAllowedPostImageUrl(s.iconUrl));
    const iconBgClass = isActive
      ? "accent-bg text-white rounded-2xl"
      : hasIcon
        ? "bg-secondary text-primary hover:accent-bg hover:text-white hover:rounded-2xl"
        : `${serverColorClass(s.name || "")} text-white hover:accent-bg hover:text-white hover:rounded-2xl`;
    return (
      <div key={s.id} className={`server-rail-item relative group ${isActive ? "is-active" : ""} ${hasUnread && !isActive ? "is-unread" : ""}`}
        onContextMenu={(e) => { e.preventDefault(); setServerMenu({ x: e.clientX, y: e.clientY, server: s }); }}
        onTouchStart={(e) => startLongPress(e, s)}
        onTouchMove={cancelLongPress}
        onTouchEnd={endLongPress}
        onTouchCancel={endLongPress}>
        <span className="server-rail-pill" />
        <Tooltip label={s.name} side="right">
          {/* PERF-1207-A: prefetch は付けない (既定の自動プリフェッチ + 下の
              hover/focus 時 prefetch で十分)。従来は prefetch 指定で全サーバー
              分の RSC を初期表示時に取得していた。hover/focus 時の先読みは残す。 */}
          <Link
            prefetch={false}
            href={href}
            onMouseEnter={() => { try { router.prefetch(href); } catch {} }}
            onFocus={() => { try { router.prefetch(href); } catch {} }}
            onClick={(e) => { if (Date.now() < suppressClickUntilRef.current) { e.preventDefault(); return; } setPendingServerId(s.id); }}
            aria-current={isActive ? "page" : undefined}
            data-unread={hasUnread ? "true" : "false"}
            className={`relative w-11 h-11 md:w-12 md:h-12 rounded-full flex items-center justify-center font-bold cursor-pointer transition-all text-[11px] md:text-base ${iconBgClass} ${isMuted ? "opacity-50 grayscale" : ""}`}
            aria-label={s.name}
          >
            {/* B1以前の任意ホストアイコンは描画せずイニシャルに落とす。 */}
            {hasIcon ? <img loading="lazy" src={optimizedImageUrl(s.iconUrl, 96)} className="w-full h-full rounded-[inherit] object-cover" alt="" /> : s.name.slice(0, 2).toUpperCase()}
            {mentionCount > 0 && (
              <span className="rail-mention-badge animate-scale-in">
                {mentionCount > 99 ? "99+" : mentionCount}
              </span>
            )}
          </Link>
        </Tooltip>
      </div>
    );
  };

  const menuServer = serverMenu?.server;
  const menuNotifyLevel = menuServer ? serverNotifyLevel(menuServer.id) : "all";
  const menuMuted = menuServer ? mutedServerIds.has(menuServer.id) : false;
  return (
    <>
    <aside className={`server-rail relative z-[20] ${inServer ? "flex" : "hidden md:flex"} ${inChannelDetail ? "hidden md:flex" : ""} w-[56px] md:w-[72px] flex-col items-center overflow-y-auto shrink-0 scroll-thin`}>
      {spec.hideTimelineNav ? (
        // Discordモード: レール最上部はロゴ風のDMホームボタン1つ＋区切り線（本家と同じ構成）。
        <RailButton active={pathname?.startsWith("/dm") || pathname?.startsWith("/groups")} href="/dm" icon={<MessagesSquare size={22} />} title="ダイレクトメッセージ" badge={msgUnread.messageTotal} />
      ) : (
        <>
          <RailButton active={pathname === "/home" || pathname?.startsWith("/profile")} href="/home" icon={<Home size={22} />} title="ホーム" />
          <RailButton active={pathname?.startsWith("/dm") || pathname?.startsWith("/groups")} href="/dm" icon={<Mail size={22} />} title="DM" badge={msgUnread.messageTotal} />
          <RailButton active={pathname?.startsWith("/notifications")} href="/notifications" icon={<Bell size={22} />} title="通知" badge={notifCount} />
        </>
      )}
      <div className="server-rail-divider" />
      {sections.map((sec) => {
        const isFolder = !!sec.folderId;
        // 今いるサーバーが入っているフォルダは畳まない（畳んだままだと自分の居場所が消えるため）。
        const containsActive = sec.items.some((s: any) => pathname?.startsWith(`/servers/${s.id}`));
        const collapsed = isFolder && collapsedFolders.has(sec.folderId!) && !containsActive;
        const folderMentions = sec.items.reduce((n: number, s: any) => n + ((serverUnread.get(s.id)?.mentions) || 0), 0);
        const folderUnread = sec.items.some((s: any) => (serverUnread.get(s.id)?.count || 0) > 0);
        const miniIcons = sec.items.slice(0, 4);
        return (
          <div key={sec.folderId ?? "none"} className="flex flex-col items-center w-full">
            {isFolder && (
              <div className={`server-rail-item relative group ${collapsed && folderUnread ? "is-unread" : ""}`}>
                <span className="server-rail-pill" />
                <button
                  type="button"
                  onClick={() => toggleFolder(sec.folderId!)}
                  className={`relative w-11 h-11 md:w-12 md:h-12 rounded-2xl flex items-center justify-center overflow-hidden transition-all ${collapsed ? "bg-secondary hover:accent-bg" : "accent-bg"}`}
                  title={`${sec.label}（${collapsed ? "展開" : "折りたたみ"}）`}
                  aria-expanded={!collapsed}
                  aria-label={`${sec.label}フォルダを${collapsed ? "展開" : "折りたたみ"}`}
                >
                  {/* C-A2: 空の灰色マスは出さない。件数に応じてミニアイコンを
                      大きく配置する（1件＝全面、2件＝左右2分割、3件＝上段全面＋
                      下段2分割、4件＝2×2）。アイコン無しのミニアイコンも
                      C-A1 と同じくサーバー名から決まる固定色にする。
                      0件のフォルダはフォルダ名の頭文字＋固定色を全面に出す。 */}
                  <span className={`grid gap-[2px] w-8 h-8 md:w-9 md:h-9 ${miniIcons.length <= 1 ? "grid-cols-1 grid-rows-1" : miniIcons.length === 2 ? "grid-cols-2 grid-rows-1" : "grid-cols-2 grid-rows-2"}`}>
                    {miniIcons.map((s: any, i: number) => {
                      const hasMiniIcon = !!(s.iconUrl && isAllowedPostImageUrl(s.iconUrl));
                      const span2 = miniIcons.length === 3 && i === 0 ? "col-span-2" : "";
                      const miniText = miniIcons.length === 1 ? "text-sm md:text-base" : miniIcons.length === 2 ? "text-[11px] md:text-xs" : "text-[8px] md:text-[11px]";
                      return hasMiniIcon ? (
                        <img loading="lazy" key={s.id} src={optimizedImageUrl(s.iconUrl, 64)} className={`w-full h-full rounded-[3px] object-cover ${span2}`} alt="" />
                      ) : (
                        <span key={s.id} className={`w-full h-full rounded-[3px] ${serverColorClass(s.name || "")} text-white flex items-center justify-center ${miniText} font-bold ${span2}`}>
                          {s.name.slice(0, 1).toUpperCase()}
                        </span>
                      );
                    })}
                    {miniIcons.length === 0 && (
                      <span className={`w-full h-full rounded-[3px] ${serverColorClass(sec.label || "")} text-white flex items-center justify-center text-sm md:text-base font-bold`}>
                        {(sec.label || "?").slice(0, 1).toUpperCase()}
                      </span>
                    )}
                  </span>
                  {collapsed && folderMentions > 0 && (
                    <span className="rail-mention-badge animate-scale-in">
                      {folderMentions > 99 ? "99+" : folderMentions}
                    </span>
                  )}
                </button>
              </div>
            )}
            {!collapsed && sec.items.map(renderServerIcon)}
            {/* C-A6: フォルダ間の区切り線はやめ、余白だけで区切る。
                区切りは aside（.server-rail）の gap: 8px が担う。
                DMボタンとサーバー群の間の1本の区切り線は残してある
                （sections.map の手前にある server-rail-divider）。 */}
          </div>
        );
      })}
      <Tooltip label="サーバーを作成" side="right">
        <button onClick={() => setShowCreate(true)}
          className="press-scale w-11 h-11 md:w-12 md:h-12 rounded-full bg-secondary hover:bg-green-600 hover:rounded-2xl transition-all flex items-center justify-center text-green-500 hover:text-white"
          aria-label="サーバーを作成">
          <Plus className="w-5 h-5 md:w-[22px] md:h-[22px]" />
        </button>
      </Tooltip>
      <RailButton active={pathname === "/servers/discover"} href="/servers/discover" icon={<Compass size={22} />} title="サーバーを探す" />
      <div className="mt-auto flex flex-col items-center w-full">
        {/* N-19 (B班 2026-11-24 後半): レール下部の設定ボタンは廃止。本家に無く、
            設定への導線はユーザーパネル内の歯車と重複していたため。並べ替え・
            フォルダボタンは残す（フォルダへの割り当て入口はここだけのため削らない）。 */}
        <Tooltip label="サーバーの並べ替え・フォルダ" side="right">
          <button
            onClick={() => setShowOrder((v) => !v)}
            className={`press-scale w-11 h-11 md:w-12 md:h-12 rounded-full flex items-center justify-center transition-all ${showOrder ? "accent-bg text-white rounded-2xl" : "bg-secondary text-muted hover:accent-bg hover:text-white hover:rounded-2xl"}`}
            aria-label="サーバーの並べ替え・フォルダ"
          >
            <ListOrdered size={22} />
          </button>
        </Tooltip>
      </div>

      {/* P2-4: 並び替え・フォルダ編集パネル。レールが狭いためボタン方式の編集画面を
          別パネルで出す。フォルダへの割り当てはここでのみ行う。 */}
      {showOrder && (
        <div className="fixed left-[76px] top-0 bottom-0 z-50 w-[320px] max-w-[86vw] bg-secondary border-r border-app shadow-xl overflow-y-auto p-4">
          <div className="flex items-center justify-between mb-3">
            <h2 className="font-bold">サーバーの並べ替え・フォルダ</h2>
            <button onClick={() => setShowOrder(false)} className="text-muted hover:text-primary p-1" aria-label="閉じる"><X size={18} /></button>
          </div>
          {orderError && <div className="text-sm text-red-400 bg-red-500/10 border border-red-500/30 rounded-lg px-3 py-2 mb-3">{orderError}</div>}
          <div className="space-y-3">
            {sections.map((sec) => (
              <div key={sec.folderId ?? "none"}>
                <div className="text-xs font-bold text-muted px-1 pb-1.5">{sec.label ?? "未分類"}</div>
                <div className="space-y-2">
                  {sec.items.map((s: any, i: number) => (
                    <div key={s.id} className="flex items-center gap-2 bg-tertiary rounded-xl px-2 py-1.5">
                      <span className="w-8 h-8 rounded-lg accent-bg text-white flex items-center justify-center text-xs font-bold shrink-0 overflow-hidden">
                        {s.iconUrl && isAllowedPostImageUrl(s.iconUrl) ? <img loading="lazy" src={optimizedImageUrl(s.iconUrl, 64)} className="w-full h-full object-cover" alt="" /> : s.name.slice(0, 2).toUpperCase()}
                      </span>
                      <span className="flex-1 min-w-0 text-sm font-medium truncate" title={s.name}>{s.name}</span>
                      <select
                        className="input !py-1 !px-2 text-xs w-[92px] shrink-0"
                        value={s.folderId || ""}
                        onChange={(e) => assignFolder(s.id, e.target.value || null)}
                        aria-label={`${s.name} のフォルダ`}
                      >
                        <option value="">未分類</option>
                        {folderList.map((f: any) => (
                          <option key={f.id} value={f.id}>{f.name}</option>
                        ))}
                      </select>
                      <span className="flex flex-col shrink-0">
                        <button onClick={() => moveServer(s.id, -1)} disabled={i === 0} className="text-muted hover:text-primary disabled:opacity-30 p-0.5" title="上に移動" aria-label="上に移動"><ArrowUp size={15} /></button>
                        <button onClick={() => moveServer(s.id, 1)} disabled={i === sec.items.length - 1} className="text-muted hover:text-primary disabled:opacity-30 p-0.5" title="下に移動" aria-label="下に移動"><ArrowDown size={15} /></button>
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            ))}
            {orderedServers.length === 0 && <div className="text-sm text-muted">参加中のサーバーがありません。</div>}
          </div>
          <div className="mt-4">
            <h3 className="font-bold text-sm mb-2">フォルダ</h3>
            <div className="flex gap-2 mb-2">
              <input className="input flex-1" placeholder="新しいフォルダ名" value={folderName} maxLength={30} onChange={(e) => setFolderName(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") createFolder(); }} />
              <button onClick={createFolder} disabled={!folderName.trim()} className="btn inline-flex items-center gap-1 disabled:opacity-50"><FolderPlus size={16} /> 作成</button>
            </div>
            <div className="space-y-1">
              {folderList.map((f: any) => (
                <div key={f.id} className="flex items-center gap-2 text-sm px-2 py-1.5 bg-tertiary rounded-xl">
                  <span className="flex-1 truncate">{f.name}</span>
                  <span className="text-xs text-muted">{f._count?.members ?? 0}件</span>
                  <button onClick={() => deleteFolder(f.id, f.name)} className="text-muted hover:text-red-400 p-1" title="フォルダを削除" aria-label="フォルダを削除"><Trash2 size={15} /></button>
                </div>
              ))}
              {folderList.length === 0 && <div className="text-sm text-muted">フォルダはまだありません。</div>}
            </div>
          </div>
        </div>
      )}

      {/* P1-8: サーバー作成は共通コンポーネントに集約 (アイコン・説明文付き)。 */}
      {showCreate && (
        <CreateServerModal
          onClose={() => setShowCreate(false)}
          onCreated={async (data) => {
            await mutate();
            if (data?.id) router.push(`/servers/${data.id}`);
          }}
        />
      )}
    </aside>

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
    </>
  );
}

function RailButton({ href, icon, title, active, badge = 0 }: any) {
  return (
    // B班 2026-11-24: DM/通知の未読はバッジだけでなく白ピルも出す（本家と同じ）。
    // 従来はバッジだけで、レールの他アイコンと未読表現がバラバラだった。
    <div className={`server-rail-item relative ${active ? "is-active" : ""} ${badge > 0 && !active ? "is-unread" : ""}`}>
      <span className="server-rail-pill" />
      <Tooltip label={badge > 0 ? `${title}(未読 ${badge}件)` : title} side="right">
        <Link prefetch={false} href={href} aria-label={badge > 0 ? `${title} 未読${badge}件` : title}
          className={`relative w-11 h-11 md:w-12 md:h-12 rounded-full flex items-center justify-center transition-all rail-btn-icon
            ${active ? "accent-bg text-white rounded-2xl" : "bg-secondary text-muted hover:accent-bg hover:text-white hover:rounded-2xl"}`}>
          {icon}
          {badge > 0 && (
            <span className="rail-mention-badge animate-scale-in">
              {badge > 99 ? "99+" : badge}
            </span>
          )}
        </Link>
      </Tooltip>
    </div>
  );
}
