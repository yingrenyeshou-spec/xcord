"use client";
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useParams, useRouter } from "next/navigation";
import Link from "next/link";
import useSWR from "swr";
import { useSession } from "next-auth/react";
import {
  Hash, Send, Plus, Users, Volume2, Mic, MicOff, Video, VideoOff, PhoneOff, Headphones, Lock,
  Trash2, UserPlus, Settings, Smile, MoreVertical, Pin, Pencil, Search, X, ScreenShare, ScreenShareOff, FolderPlus, UserMinus, CornerUpLeft,
  Clock, Ban, ExternalLink, MessageCircle, ShieldCheck, ChevronDown, Copy, ChevronLeft, ChevronUp, LogOut, Link2, Mail, Bell, BellOff, Check, CheckCheck, Flag, Calendar, Forward, AudioLines, Keyboard, MessagesSquare, MoreHorizontal, Megaphone, FileText,
} from "lucide-react";
import { getSocket } from "@/lib/socket";
import { startGameWait } from "@/lib/gameWait";
import { extractGameIdFromContent, stripGameMarker } from "@/lib/gameState";
import { formatClockTime, normalizeChannelName } from "@/lib/utils";
import { isValidAccentColor } from "@/lib/validation";
import MentionText from "@/components/MentionText";
import MentionInput, { type MentionInputHandle } from "@/components/MentionInput";
import { uploadAttachments } from "@/lib/upload";
import ChannelGameButton from "@/components/ChannelGameButton";
import GameInviteCard from "@/components/GameInviteCard";
import dynamic from "next/dynamic";
// P1-6: 重い・まれにしか開かないコンポーネントは遅延読み込みにする。
// ServerSettingsModal (49KB)・ServerInviteModal は開くときだけ、
// EmojiPicker はピッカーを開くときだけ読み込む。チャンネルページの初期表示には
// 含まれないため、初回バンドルが軽くなる。
const EmojiPicker = dynamic(() => import("@/components/EmojiPicker"), { ssr: false });
const GifPicker = dynamic(() => import("@/components/GifPicker"), { ssr: false });
const ServerInviteModal = dynamic(() => import("@/components/ServerInviteModal"), { ssr: false });
const ServerSettingsModal = dynamic(() => import("@/components/ServerSettingsModal"), { ssr: false });
// 伝言ゲームのパネルは開くときだけ読み込む (チャンネルページの初期表示には含めない)。
const GamePanel = dynamic(() => import("@/components/GamePanel"), { ssr: false });
// PERF-1207-A: 通報・転送・サーバー検索モーダルも開くときだけ読み込む
// (いずれも条件付き描画のため、初期チャンクから外れる)。
const ReportModal = dynamic(() => import("@/components/ReportModal"), { ssr: false });
const ForwardMessageModal = dynamic(() => import("@/components/ForwardMessageModal"), { ssr: false });
const ServerSearchModal = dynamic(() => import("@/components/ServerSearchModal"), { ssr: false });
import ImageUploadButton from "@/components/ImageUploadButton";
import VoiceMessageRecorder from "@/components/VoiceMessageRecorder";
import AttachmentGrid from "@/components/AttachmentGrid";
import Avatar from "@/components/Avatar";
import FloatingPanel from "@/components/FloatingPanel";
import VoiceUserPanel from "@/components/VoiceUserPanel";
import CallDeviceSettings from "@/components/CallDeviceSettings";
import ReactionBar, { aggregateReactions } from "@/components/ReactionBar";
import ServerEventsPanel from "@/components/ServerEventsPanel";
import SoundboardPanel from "@/components/SoundboardPanel";
import ChannelWelcome from "@/components/ChannelWelcome";
import { recordEmojiUse } from "@/lib/recentEmojis";
import { playUiSound } from "@/lib/uiSounds";
import { ReplyComposerBanner, ReplyReference } from "@/components/ChatReply";
import { DiscordDateDivider, formatFullTime, formatShortTime, isSameDay } from "@/components/DiscordMessageRow";
import { registerEsc } from "@/lib/escStack";
import { useVoiceCall } from "@/contexts/VoiceCallContext";
import { useColumnWidth } from "@/hooks/useColumnWidth";
import ScreenShareView from "@/components/ScreenShareView";
import VoiceCallEvents from "@/components/VoiceCallEvents";
import { formatCallDuration } from "@/lib/voiceFormat";
import { useMicLevel, speakingRingStyle } from "@/hooks/useVoiceActivity";
import { runChatCommand } from "@/lib/chatCommands";
import {isAllowedPostImageUrl, optimizedAvatarUrl, optimizedImageUrl, cssBackgroundUrl} from "@/lib/imagekitUrl";
import { recordChannelVisit } from "@/lib/recentChannels";

// 通知レベル（グループDMの NOTIFY_OPTIONS と同じ文言）。
const NOTIFY_OPTIONS: { value: "all" | "mentions" | "none"; label: string }[] = [
  { value: "all", label: "すべて通知" },
  { value: "mentions", label: "メンションのみ" },
  { value: "none", label: "通知しない" },
];

// D2: メンバー一覧の開閉の既定値。ユーザーの明示的な開閉を localStorage に
// 覚え、未設定なら閉じる (2026-12-08 サポートチケット cmxe0hm0n002jwus7wskmqll4:
// サーバーを開くたびにメンバー一覧が自動で開いて邪魔、という報告のため
// デスクトップ既定オープン (window.innerWidth >= 768) をやめた)。
const MEMBERS_OPEN_KEY = "xcord:members-open";
function defaultMembersOpen(): boolean {
  if (typeof window === "undefined") return false;
  try {
    const saved = window.localStorage.getItem(MEMBERS_OPEN_KEY);
    if (saved === "1") return true;
    if (saved === "0") return false;
  } catch {}
  return false;
}
import { usePresenceStatus } from "@/hooks/usePresenceStatus";
import { useActivity } from "@/hooks/useActivity";
import { activityText } from "@/lib/activity";
import { usePeerVolume } from "@/hooks/usePeerVolume";
import { useReadStatesCached } from "@/hooks/useSharedData";
import Tooltip from "@/components/Tooltip";
import ThreadListModal from "@/components/ThreadListModal";
import ForumPanel from "@/components/ForumPanel";
import StagePanel from "@/components/StagePanel";
import { hasServerPermission, topColorRole, topIconRole, topRolePosition, canSendInChannel, canManageMessagesInChannel } from "@/lib/permissions";
import { getRoleBadgeStyle, getRoleTextStyle, isGradientRole } from "@/lib/roleStyles";
import ProfileBadgeShelf from "@/components/ProfileBadgeShelf";
import RoleIcon from "@/components/RoleIcon";
import LoadingScreen from "@/components/LoadingScreen";

const fetcher = (url: string) => fetch(url).then((r) => r.json());

// D4: チャンネル切替時のメッセージ行スケルトン（Discord風）。
// messages が未取得（SWR 読み込み中）の間だけ表示する。
function ChannelMessageSkeleton() {
  const widths = [28, 22, 34, 26, 30];
  return (
    <div className="px-3 py-2 space-y-5" aria-hidden="true">
      {widths.map((w, i) => (
        <div key={i} className="flex gap-3">
          <div className="skeleton w-10 h-10 rounded-full shrink-0" />
          <div className="flex-1 min-w-0 space-y-2 py-1">
            <div className="skeleton h-3 rounded" style={{ width: `${w}%` }} />
            <div className="skeleton h-3 rounded w-11/12" />
            <div className="skeleton h-3 rounded w-3/5" />
          </div>
        </div>
      ))}
    </div>
  );
}

// モバイル版discordのように、画面左端からの右スワイプでサーバー/チャンネル一覧を開く。
// (誤爆を避けるため、開始位置が画面端に近いスワイプだけを対象にする)
function useSwipeFromEdge(onSwipeRight: () => void) {
  const start = useRef<{ x: number; y: number } | null>(null);
  const onTouchStart = (e: React.TouchEvent) => {
    const t = e.touches[0];
    // タッチ開始位置が、この要素自身の左端から40px以内かどうかで判定する
    // (この要素はサーバーアイコン列の右隣に配置されているため、画面座標ではなく相対座標で見る)
    const rect = e.currentTarget.getBoundingClientRect();
    start.current = t.clientX - rect.left <= 40 ? { x: t.clientX, y: t.clientY } : null;
  };
  const onTouchMove = (e: React.TouchEvent) => {
    if (!start.current) return;
    const t = e.touches[0];
    const dx = t.clientX - start.current.x;
    const dy = t.clientY - start.current.y;
    if (dx > 60 && Math.abs(dy) < 60) {
      onSwipeRight();
      start.current = null;
    }
  };
  const onTouchEnd = () => { start.current = null; };
  return { onTouchStart, onTouchMove, onTouchEnd };
}

// 開いているチャンネル一覧を左スワイプで閉じる
function useSwipeToClose(onSwipeLeft: () => void) {
  const start = useRef<{ x: number; y: number } | null>(null);
  const onTouchStart = (e: React.TouchEvent) => {
    const t = e.touches[0];
    start.current = { x: t.clientX, y: t.clientY };
  };
  const onTouchMove = (e: React.TouchEvent) => {
    if (!start.current) return;
    const t = e.touches[0];
    const dx = t.clientX - start.current.x;
    const dy = t.clientY - start.current.y;
    if (dx < -60 && Math.abs(dy) < 60) {
      onSwipeLeft();
      start.current = null;
    }
  };
  const onTouchEnd = () => { start.current = null; };
  return { onTouchStart, onTouchMove, onTouchEnd };
}

export default function ChannelPage() {
  const params = useParams();
  const router = useRouter();
  const serverId = params?.id as string;
  const channelId = params?.channelId as string;
  const { data: session } = useSession();
  const meId = (session?.user as any)?.id;
  const meName = session?.user?.name || "";

  // 2026-11-24 日次 #4: サーバー詳細はメンバー50件ずつページングで取る。
  // 未指定だと全件返るため、大規模サーバーで初回ペイロードが肥大化していた。
  const [membersLimit, setMembersLimit] = useState(50);
  const membersLoadMoreRef = useRef<HTMLDivElement | null>(null);
  // C-U6: 自動読み込みの多重発火ガード（前回の自動読み込み分が届くまで次を送らない）。
  const membersAutoLoadRef = useRef({ limit: 50, count: 0 });
  const { data: server, mutate: mutateServer, isValidating: isValidatingServer } = useSWR(`/api/servers/${serverId}?membersLimit=${membersLimit}`, fetcher);
  // ページングで切れた分は、メンション候補・自分の権限判定・非公開設定の
  // メンバー選択など全件を前提にする箇所のため別途全件で取る。
  // 50人以下のサーバーではページング結果がそのまま全件なので取らない。
  const membersTotal = (server as any)?.membersTotal ?? server?.members?.length ?? 0;
  const { data: fullServer } = useSWR(
    server && membersTotal > (server.members?.length ?? 0) ? `/api/servers/${serverId}` : null,
    fetcher
  );
  const allMembers = (fullServer as any)?.members ?? server?.members ?? [];
  // B-49: スレッドは server.threads に入っている。現在のチャンネル検索は両方見る。
  const currentChannel = server?.channels?.find((c: any) => c.id === channelId) || server?.threads?.find((c: any) => c.id === channelId);
  const isVoice = currentChannel?.type === "voice" || currentChannel?.type === "stage";
  const isForum = currentChannel?.type === "forum";

  // サーバーTOP(/servers/[id])を開いたときに戻ってこられるよう、最後に見ていた
  // "テキスト"チャンネルだけを記録する(ボイスチャンネルを記録すると、次回サーバーを
  // 開くたびにボイスチャンネル画面が表示される不具合の原因になるため対象外にする)
  useEffect(() => {
    // スレッドは lastChannel に記録しない（サーバーを開いたときにスレッドへ飛ぶのを防ぐ）。
    if (!serverId || !channelId || !currentChannel || isVoice || currentChannel.threadOfId) return;
    try {
      localStorage.setItem(`lastChannel:${serverId}`, channelId);
    } catch {}
    // 2026-11-22 日次 #4: 「最近のチャンネル」にも訪問を記録する
    // (isPrivate 付きで記録し、鍵チャンネルに鍵アイコンを出す)。
    recordChannelVisit({
      serverId,
      channelId,
      channelName: currentChannel.name || "",
      channelType: currentChannel.type || "text",
      isPrivate: !!currentChannel.isPrivate,
    });
  }, [serverId, channelId, currentChannel, isVoice]);

  // AI-UI修正 第3波 3-3 (2026-11-27, C-U1対): SidebarNav の「サーバー」リンクが
  // 最後に開いたサーバーへ飛ぶための記録。読む側は Team B が実装する。
  useEffect(() => {
    if (!serverId) return;
    try {
      localStorage.setItem("xcord:lastServerId", serverId);
    } catch {}
  }, [serverId]);

  // 開いているチャンネルが削除された／見えなくなった場合はサーバーホームへ。
  // server 取得前（undefined）や別サーバーの古いキャッシュでは判定しない。
  // サーバー自体が開けない場合（server.error）は /dm へ。
  const ghostRedirectRef = useRef<string | null>(null);
  useEffect(() => {
    if (!server) return;
    const key = `${serverId}:${channelId}`;
    if (ghostRedirectRef.current === key) return;
    if ((server as any).error) {
      ghostRedirectRef.current = key;
      router.replace("/dm");
      return;
    }
    if (server.id !== serverId) return;
    if (!currentChannel) {
      ghostRedirectRef.current = key;
      router.replace(`/servers/${serverId}`);
    }
  }, [server, currentChannel, serverId, channelId, router]);

  // D3: Alt+↑↓ チャンネル移動（Discord）。表示順はサイドバーと同じ
  // （未分類 → カテゴリ順、各カテゴリ内は表示順）で、テキストチャンネルのみ対象。
  useEffect(() => {
    const onChannelNav = (ev: Event) => {
      if (!server?.channels) return;
      const dir = (ev as CustomEvent).detail?.dir ?? 1;
      const categories = server.categories || [];
      const isText = (c: any) => c.type === "text" || !c.type;
      const ordered = [
        ...server.channels.filter((c: any) => !c.categoryId && isText(c)),
        ...categories.flatMap((cat: any) =>
          server.channels.filter((c: any) => c.categoryId === cat.id && isText(c))
        ),
      ];
      if (!ordered.length) return;
      const i = ordered.findIndex((c: any) => c.id === channelId);
      const next = i < 0 ? (dir > 0 ? ordered[0] : ordered[ordered.length - 1]) : ordered[(i + dir + ordered.length) % ordered.length];
      if (next && next.id !== channelId) router.push(`/servers/${serverId}/channels/${next.id}`);
    };
    window.addEventListener("app:channel-nav", onChannelNav);
    return () => window.removeEventListener("app:channel-nav", onChannelNav);
  }, [server, serverId, channelId, router]);

  // 未読状態(サーバー/チャンネル単位) → チャンネルリストで「新着あり」を whitish にする
  // #15: /api/read-states のポーラーは ServerRail（レイアウト常駐）に集約済み。
  // ここはキャッシュ読み取りのみ（SWR が ServerRail の更新を全フックへ配信する）。
  const { data: readStates, mutate: mutateReadStates } = useReadStatesCached();
  // ブロックしたユーザーのメッセージはチャンネルで隠す。ブロック一覧は表示側で使うだけ。
  const { data: blocksData } = useSWR("/api/me/blocks", fetcher);
  const blockedUserIds = useMemo(() => new Set((blocksData?.blocked || []).map((u: any) => u.id)), [blocksData]);
  const unreadByChannel = new Map<string, number>(
    (readStates?.channels || []).map((c: any) => [c.channelId, c.count])
  );
  const unreadByServer = new Map<string, number>(
    (readStates?.servers || []).map((s: any) => [s.serverId, s.count])
  );
  const mentionsByServer = new Map<string, number>(
    (readStates?.servers || []).map((s: any) => [s.serverId, s.mentions])
  );
  // P1-8: チャンネルごとの未読メンション件数 (/api/read-states の mentions は
  // channelId 単位。read=false のものだけを合計する)。
  const mentionsByChannel = new Map<string, number>();
  for (const m of readStates?.mentions || []) {
    if (m.read) continue;
    mentionsByChannel.set(m.channelId, (mentionsByChannel.get(m.channelId) || 0) + (m.count || 0));
  }

  const [showNewChannel, setShowNewChannel] = useState(false);
  const [creatingChannel, setCreatingChannel] = useState(false);
  const [newChannelName, setNewChannelName] = useState("");
  const [newChannelType, setNewChannelType] = useState<"text" | "voice" | "forum" | "stage">("text");
  const [newChannelCategory, setNewChannelCategory] = useState<string | null>(null);
  const [newChannelPrivate, setNewChannelPrivate] = useState(false);
  const [showMembers, setShowMembers] = useState(defaultMembersOpen);
  const [showChannels, setShowChannels] = useState(false);
  // D4: チャンネル一覧・メンバー一覧の幅リサイズ（デスクトップのみ。
  // 幅は localStorage に保存する。モバイルのドロワー幅には干渉しない）。
  const channelListW = useColumnWidth("xcord:channel-list-w", 240);
  const memberListW = useColumnWidth("xcord:member-list-w", 240);
  const [showInvite, setShowInvite] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  // N-02 (B班 2026-11-24): ヘッダーのボタン5個をシェブロン付きドロップダウン1つに
  // 集約する（本家と同じ構成）。各ボタンの機能はメニュー内に残す。
  const [showServerMenu, setShowServerMenu] = useState(false);
  const [showServerMenuNotif, setShowServerMenuNotif] = useState(false);
  const [showEvents, setShowEvents] = useState(false);
  useEffect(() => {
    if (!showServerMenu) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { setShowServerMenu(false); setShowServerMenuNotif(false); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [showServerMenu]);

  // サーバー/チャンネルの通知レベル（/api/read-states の mutes から読む）。
  const serverMuteEntry = (readStates as any)?.mutes?.servers?.find((s: any) => s.serverId === serverId);
  const serverNotifyLevel = serverMuteEntry?.notifyLevel || "all";
  const setServerNotifyLevel = async (level: "all" | "mentions" | "none") => {
    setShowServerMenu(false);
    setShowServerMenuNotif(false);
    mutateReadStates((prev: any) => {
      if (!prev) return prev;
      const servers = [...(prev.mutes?.servers || [])];
      const i = servers.findIndex((s: any) => s.serverId === serverId);
      const entry = { serverId, muted: level === "none", notifyLevel: level };
      if (i >= 0) servers[i] = entry; else servers.push(entry);
      return { ...prev, mutes: { ...(prev.mutes || { channels: [] }), servers } };
    }, { revalidate: false });
    await fetch(`/api/servers/${serverId}/mute`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ notifyLevel: level, muted: level === "none" }) }).then((res) => {
      if (!res.ok) throw new Error("mute failed");
    }).catch(() => {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "通知設定の変更に失敗しました。", kind: "discord" } }));
    });
    // 失敗時は mutateReadStates() の再取得で楽観更新を巻き戻す。
    mutateReadStates();
  };
  const channelMuteEntry = (readStates as any)?.mutes?.channels?.find((c: any) => c.channelId === channelId);
  const channelNotifyLevel = channelMuteEntry?.notifyLevel || "all";
  const setChannelNotifyLevel = async (level: "all" | "mentions" | "none") => {
    mutateReadStates((prev: any) => {
      if (!prev) return prev;
      const channels = [...(prev.mutes?.channels || [])];
      const i = channels.findIndex((c: any) => c.channelId === channelId);
      const entry = { channelId, muted: level === "none", notifyLevel: level };
      if (i >= 0) channels[i] = entry; else channels.push(entry);
      return { ...prev, mutes: { ...(prev.mutes || { servers: [] }), channels } };
    }, { revalidate: false });
    await fetch(`/api/channels/${channelId}/mute`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ notifyLevel: level, muted: level === "none" }) }).then((res) => {
      if (!res.ok) throw new Error("mute failed");
    }).catch(() => {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "通知設定の変更に失敗しました。", kind: "discord" } }));
    });
    // 失敗時は mutateReadStates() の再取得で楽観更新を巻き戻す。
    mutateReadStates();
  };
  // D2: チャンネル行の右クリックメニュー用。任意チャンネルの通知レベル。
  const notifyLevelByChannel = new Map<string, string>(
    ((readStates as any)?.mutes?.channels || []).map((c: any) => [c.channelId, c.notifyLevel || "all"])
  );
  // D2: 任意チャンネルを既読にする（右クリック「既読にする」用）。
  // TextChannelPanel の markChannelRead と同じ POST + 楽観更新で、
  // 行の未読バッジ・メンションバッジが即座に消える。
  const markChannelReadById = async (targetChannelId: string) => {
    mutateReadStates((prev: any) => {
      if (!prev) return prev;
      return {
        ...prev,
        channels: (prev.channels || []).map((c: any) =>
          c.channelId === targetChannelId ? { ...c, count: 0 } : c
        ),
        mentions: (prev.mentions || []).map((m: any) =>
          m.channelId === targetChannelId ? { ...m, read: true, count: 0 } : m
        ),
      };
    }, { revalidate: false });
    try {
      await fetch("/api/read-states", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ channelId: targetChannelId }),
      });
    } catch {}
    mutateReadStates();
  };
  // D2: 任意チャンネルの通知レベルを変更する（右クリックメニュー用）。
  const setChannelNotifyLevelFor = async (targetChannelId: string, level: "all" | "mentions" | "none") => {
    mutateReadStates((prev: any) => {
      if (!prev) return prev;
      const channels = [...(prev.mutes?.channels || [])];
      const i = channels.findIndex((c: any) => c.channelId === targetChannelId);
      const entry = { channelId: targetChannelId, muted: level === "none", notifyLevel: level };
      if (i >= 0) channels[i] = entry; else channels.push(entry);
      return { ...prev, mutes: { ...(prev.mutes || { servers: [] }), channels } };
    }, { revalidate: false });
    try {
      const res = await fetch(`/api/channels/${targetChannelId}/mute`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ notifyLevel: level, muted: level === "none" }),
      });
      if (!res.ok) throw new Error("mute failed");
    } catch {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "通知設定の変更に失敗しました。", kind: "discord" } }));
    }
    mutateReadStates();
  };
  // 伝言ゲームのパネル。{ open, gameId } (gameId=null なら新規作成フォーム)。
  const [gamePanel, setGamePanel] = useState<{ open: boolean; gameId: string | null }>({ open: false, gameId: null });

  // 開催通知 (?game=<id> 付き URL) からの遷移: 開いたらそのゲームのパネルを
  // 直接開く。パラメータはその場で消し、リロードで再オープンしないようにする。
  // useSearchParams は使わず window.location.search を読む (Suspense 不要)。
  useEffect(() => {
    try {
      const gid = new URLSearchParams(window.location.search).get("game");
      if (!gid) return;
      setGamePanel({ open: true, gameId: gid });
      const url = new URL(window.location.href);
      url.searchParams.delete("game");
      window.history.replaceState(null, "", url.pathname + url.search + url.hash);
    } catch {}
  }, []);

  // 伝言ゲームのロビー待機 (最小化) からの復帰: フロートからの「開く」要求。
  // ?game= のマウント時処理は既に開いているページでは走らないため、
  // イベントでも開けるようにする。別チャンネルのゲームは無視する。
  useEffect(() => {
    const onOpenGame = (e: Event) => {
      const detail = (e as CustomEvent).detail as { gameId?: string; channelId?: string } | undefined;
      if (!detail || detail.channelId !== channelId || typeof detail.gameId !== "string" || !detail.gameId) return;
      setGamePanel({ open: true, gameId: detail.gameId });
      try {
        const url = new URL(window.location.href);
        url.searchParams.delete("game");
        window.history.replaceState(null, "", url.pathname + url.search + url.hash);
      } catch {}
    };
    window.addEventListener("app:open-game", onOpenGame);
    return () => window.removeEventListener("app:open-game", onOpenGame);
  }, [channelId]);

  // カテゴリの折りたたみ状態。本家Discordと同じくサーバーごとに端末側で記憶する
  // (サーバー設定の一部ではなく、あくまで自分のクライアント側の表示状態のため)。
  const [collapsedCategories, setCollapsedCategories] = useState<Set<string>>(new Set());
  useEffect(() => {
    if (!serverId) return;
    try {
      const raw = localStorage.getItem(`collapsedCategories:${serverId}`);
      setCollapsedCategories(new Set(raw ? JSON.parse(raw) : []));
    } catch {
      setCollapsedCategories(new Set());
    }
  }, [serverId]);
  const toggleCategoryCollapsed = (categoryId: string) => {
    setCollapsedCategories((prev) => {
      const next = new Set(prev);
      if (next.has(categoryId)) next.delete(categoryId);
      else next.add(categoryId);
      try { localStorage.setItem(`collapsedCategories:${serverId}`, JSON.stringify(Array.from(next))); } catch {}
      return next;
    });
  };

  const isOwner = server?.ownerId === meId;
  const me = allMembers.find((m: any) => m.userId === meId);
  // プレゼンス／アクティビティは全員分見る（表示はページング分だけ）。
  const memberPresence = usePresenceStatus(allMembers.map((m: any) => m.userId));
  // Discord風アクティビティ表示: メンバー一覧・プロフィールカード用。
  // ソケットの presence には activity が載っていないため、API 経由で取る。
  const memberActivities = useActivity(allMembers.map((m: any) => m.userId));
  // ヘッダー用のオンライン人数（メンバー一覧の表示はページング分のため別途数える）。
  const onlineCountAll = allMembers.filter((m: any) => !!memberPresence[m.userId]?.online).length;
  // P1-8: 退出・キック・BAN の確認はネイティブ confirm() ではなく
  // 確認モーダル (ConfirmModal) で行う。confirmState に確認内容と実行する
  // 処理を入れ、モーダルの「実行」で呼ぶ。
  const [confirmState, setConfirmState] = useState<null | { title: string; message: string; confirmLabel: string; onConfirm: () => void }>(null);
  // P1-8: カテゴリ追加も prompt() ではなくインライン入力で行う。
  const [showAddCategory, setShowAddCategory] = useState(false);
  const [creatingCategory, setCreatingCategory] = useState(false);
  const [newCategoryName, setNewCategoryName] = useState("");
  // P2-4: メンバー一覧の検索クエリ (他の state と同じ場所で宣言する。
  // `if (!server) return` の後ろに置くと Hooks の順序が変わってしまうため)。
  const [memberQuery, setMemberQuery] = useState("");
  // AI-UI修正 第2波 (2026-11-27): メンバー検索ボックスは常駐させず、
  // 見出し行の虫眼鏡を押したときだけ出す。
  const [showMemberSearch, setShowMemberSearch] = useState(false);

  const leaveServer = async () => {
    if (!me?.id) return;
    setConfirmState({
      title: "サーバーから退出",
      message: `「${server?.name}」から退出しますか?`,
      confirmLabel: "退出する",
      onConfirm: async () => {
        const res = await fetch(`/api/servers/${serverId}/members/${me.id}`, { method: "DELETE" });
        if (res.ok) router.replace("/dm");
        else {
          const json = await res.json().catch(() => ({}));
          alert(json.error || "退出できませんでした");
        }
      },
    });
  };
  const canManageChannels = isOwner || hasServerPermission("MANAGE_CHANNELS", { isOwner: false, roles: me?.roles || [] });
  // P1-8: 設定ボタンは API (PATCH /api/servers/[id] は MANAGE_SERVER 権限者も許可)
  // と同じ条件で表示する。従来はオーナーのみに表示され、管理者は設定を開けなかった。
  const canManageServer = isOwner || hasServerPermission("MANAGE_SERVER", { isOwner: false, roles: me?.roles || [] });
  // B-52: チャンネルごとの権限上書きを反映した送信・管理可否。
  // チャンネルが見つからない（削除済み等）場合は送信不可にする。true にフォールバックすると
  // ゴースト表示のまま送信できてしまうため、undefined のときは false。
  // 2026-12-08 日次 #1: お知らせチャンネルはオーナー／MANAGE_MESSAGES 保持者
  // のみ送信可（サーバー側 POST と同じ条件）。canSendInChannel だけだと一般
  // メンバーにもコンポーザーが出て送信時に 403 になる。
  const canPostAnnouncement = isOwner || hasServerPermission("MANAGE_MESSAGES", { isOwner: false, roles: me?.roles || [] });
  const channelAnnouncementReadOnly = !!(currentChannel?.isAnnouncement && !canPostAnnouncement);
  const channelCanSend = currentChannel ? canSendInChannel(currentChannel, { isOwner, roles: me?.roles || [], serverMemberId: me?.id }) && !channelAnnouncementReadOnly : false;
  // 2026-12-08 日次 #10: @everyone/@here はサーバー側 canUseSpecialMention
  // と同じ条件（オーナー／MANAGE_MESSAGES／MANAGE_CHANNELS／MANAGE_SERVER）の
  // 人だけ候補に出す。スローモードの迂回も MANAGE_MESSAGES と同じ条件。
  const canSpecialMention = canPostAnnouncement || hasServerPermission("MANAGE_CHANNELS", { isOwner: false, roles: me?.roles || [] }) || hasServerPermission("MANAGE_SERVER", { isOwner: false, roles: me?.roles || [] });
  const channelCanManageMessages = currentChannel ? canManageMessagesInChannel(currentChannel, { isOwner, roles: me?.roles || [], serverMemberId: me?.id }) : false;
  const canKick = isOwner || hasServerPermission("KICK_MEMBERS", { isOwner: false, roles: me?.roles || [] });
  const canBan = isOwner || hasServerPermission("BAN_MEMBERS", { isOwner: false, roles: me?.roles || [] });
  const canTimeout = isOwner || hasServerPermission("TIMEOUT_MEMBERS", { isOwner: false, roles: me?.roles || [] });
  const canManageRoles = isOwner || hasServerPermission("MANAGE_ROLES", { isOwner: false, roles: me?.roles || [] });
  const myTopRolePosition = isOwner ? Infinity : topRolePosition(me?.roles || []);
  // フレンド判定用(サーバー用プロフィールから直接DMを開けるようにする)
  const { data: friendsData } = useSWR("/api/friends", fetcher);
  const friendIds = new Set<string>((friendsData?.friends || []).map((f: any) => f.id));
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number } | null>(null);
  const [voiceParticipantsByChannel, setVoiceParticipantsByChannel] = useState<Record<string, any[]>>({});

  // ボイスチャンネル欄下の参加者リストに「自分」が含まれない問題への対策。
  // socket側のルーム再構築タイミングによっては自分の分の voice:state が
  // 一時的に欠けることがあるため、現在接続中チャンネルには自分自身を必ずマージする。
  const { data: meData } = useSWR(session?.user ? "/api/me" : null, fetcher);
  const { joined: voiceJoined, channelId: activeVoiceChannelId, audioEnabled: voiceAudioEnabled, screenSharing: voiceScreenSharing } = useVoiceCall();
  const voiceParticipantsByChannelWithSelf: Record<string, any[]> = { ...voiceParticipantsByChannel };
  if (voiceJoined && activeVoiceChannelId) {
    const list = voiceParticipantsByChannelWithSelf[activeVoiceChannelId] || [];
    const hasSelf = list.some((p: any) => p.userId === meId);
    if (!hasSelf) {
      voiceParticipantsByChannelWithSelf[activeVoiceChannelId] = [
        ...list,
        {
          socketId: "self",
          userId: meId,
          name: meName,
          displayName: meData?.displayName || meName,
          avatarUrl: meData?.avatarUrl || null,
          video: false,
          audio: voiceAudioEnabled,
          screenSharing: voiceScreenSharing,
          speakingLevel: 0,
        },
      ];
    }
  }

  const createChannel = async () => {
    if (!newChannelName.trim() || creatingChannel) return;
    setCreatingChannel(true);
    try {
      const res = await fetch(`/api/servers/${serverId}/channels`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: newChannelName, type: newChannelType, categoryId: newChannelCategory, isPrivate: newChannelPrivate }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: (data as any)?.error || "チャンネルの作成に失敗しました。", kind: "discord" } }));
        return;
      }
      setNewChannelName("");
      setNewChannelPrivate(false);
      setShowNewChannel(false);
      mutateServer();
    } finally {
      setCreatingChannel(false);
    }
  };

  // チャンネル/カテゴリのドラッグ&ドロップによる並び替え・移動
  const moveChannelTo = async (moveChannelId: string, categoryId: string | null, position: number) => {
    if (!canManageChannels) return;
    const res = await fetch(`/api/servers/${serverId}/channels/${moveChannelId}`, {
      method: "PATCH", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ categoryId, position }),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: (data as any)?.error || "チャンネルの移動に失敗しました。", kind: "discord" } }));
    }
    mutateServer();
  };
  // カテゴリの入れ替え実行中フラグ（連打で同じ入れ替えが重なるのを防ぐ）。
  const reorderingCategoriesRef = useRef(false);
  const reorderCategories = async (a: any, b: any) => {
    if (!canManageChannels || reorderingCategoriesRef.current) return;
    reorderingCategoriesRef.current = true;
    try {
      // 2件の PATCH を並行に送ると、それぞれが「差し込んで全件振り直し」を
      // 行うため連打・同時操作で最終順序が不定になる。逐次にする。
      // 2026-11-22 日次 #3: 各 PATCH の成否を確認する。1件目が失敗したら
      // 2件目は送らず、トーストを出してサーバー側の順序に巻き戻す。
      const resA = await fetch(`/api/servers/${serverId}/categories/${a.id}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ position: b.position }),
      });
      if (!resA.ok) {
        const data = await resA.json().catch(() => ({}));
        window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: (data as any)?.error || "カテゴリの並び替えに失敗しました。", kind: "discord" } }));
        mutateServer();
        return;
      }
      const resB = await fetch(`/api/servers/${serverId}/categories/${b.id}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ position: a.position }),
      });
      if (!resB.ok) {
        const data = await resB.json().catch(() => ({}));
        window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: (data as any)?.error || "カテゴリの並び替えに失敗しました。", kind: "discord" } }));
        mutateServer();
        return;
      }
      mutateServer();
    } catch {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "カテゴリの並び替えに失敗しました。", kind: "discord" } }));
      mutateServer();
    } finally {
      reorderingCategoriesRef.current = false;
    }
  };

  const timeoutMember = async (memberId: string, minutes: number) => {
    try {
      const res = await fetch(`/api/servers/${serverId}/members/${memberId}/timeout`, {
        method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ minutes }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: (data as any)?.error || "タイムアウトに失敗しました。", kind: "discord" } }));
        return;
      }
    } catch {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "タイムアウトに失敗しました。", kind: "discord" } }));
      return;
    }
    mutateServer();
  };
  const clearTimeout_ = async (memberId: string) => {
    try {
      const res = await fetch(`/api/servers/${serverId}/members/${memberId}/timeout`, { method: "DELETE" });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: (data as any)?.error || "タイムアウトの解除に失敗しました。", kind: "discord" } }));
        return;
      }
    } catch {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "タイムアウトの解除に失敗しました。", kind: "discord" } }));
      return;
    }
    mutateServer();
  };
  const banMember = async (memberId: string) => {
    setConfirmState({
      title: "メンバーをBAN",
      message: "このメンバーをBANしますか? 再参加・招待リンクの利用ができなくなります。",
      confirmLabel: "BANする",
      onConfirm: async () => {
        const res = await fetch(`/api/servers/${serverId}/bans`, {
          method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ memberId }),
        });
        if (res.ok) mutateServer();
        else {
          const data = await res.json().catch(() => ({}));
          window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: (data as any)?.error || "BANに失敗しました。", kind: "discord" } }));
        }
      },
    });
  };

  const kickMember = async (memberId: string) => {
    setConfirmState({
      title: "メンバーをキック",
      message: "このメンバーをキックしますか? 再参加は可能です。",
      confirmLabel: "キックする",
      onConfirm: async () => {
        const res = await fetch(`/api/servers/${serverId}/members/${memberId}`, { method: "DELETE" });
        if (res.ok) mutateServer();
        else {
          const data = await res.json().catch(() => ({}));
          window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: (data as any)?.error || "キックに失敗しました。", kind: "discord" } }));
        }
      },
    });
  };

  const assignRole = async (memberId: string, roleId: string) => {
    const res = await fetch(`/api/servers/${serverId}/members/${memberId}/roles`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ roleId }),
    });
    if (res.ok) mutateServer();
    else { const data = await res.json().catch(() => ({})); if (data.error) alert(data.error); }
  };
  const unassignRole = async (memberId: string, roleId: string) => {
    const res = await fetch(`/api/servers/${serverId}/members/${memberId}/roles?roleId=${roleId}`, { method: "DELETE" });
    if (res.ok) mutateServer();
    else { const data = await res.json().catch(() => ({})); if (data.error) alert(data.error); }
  };

  // P1-8: カテゴリ追加は prompt() ではなくサイドバー内のインライン入力で行う
  // (右クリックメニュー「カテゴリを追加」から開く)。
  const submitAddCategory = async () => {
    const name = newCategoryName.trim();
    if (!name || creatingCategory) return;
    setCreatingCategory(true);
    try {
      const res = await fetch(`/api/servers/${serverId}/categories`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: (data as any)?.error || "カテゴリの作成に失敗しました。", kind: "discord" } }));
        return;
      }
      setNewCategoryName("");
      setShowAddCategory(false);
      mutateServer();
    } finally {
      setCreatingCategory(false);
    }
  };


  useEffect(() => {
    const voiceChannelIds = (server?.channels || [])
      .filter((c: any) => c.type === "voice" || c.type === "stage")
      .map((c: any) => c.id);
    if (voiceChannelIds.length === 0) {
      setVoiceParticipantsByChannel({});
      return;
    }

    const socket = getSocket();
    const handleVoiceState = ({ channelId: updatedChannelId, participants }: any) => {
      if (!voiceChannelIds.includes(updatedChannelId)) return;
      setVoiceParticipantsByChannel((prev) => ({ ...prev, [updatedChannelId]: participants || [] }));
    };

    socket.on("voice:state", handleVoiceState);
    socket.emit("voice:subscribe", { channelIds: voiceChannelIds });
    // 2026-11-19: 再接続時に voice-list: への参加が消える (ソケットIDが変わるため)。
    // 再購読しないとサイドバーの参加者一覧が更新されなくなる (usePresence と同じ方式)。
    // 通話中のタイルは VoiceCallContext が voice:join を再送して復帰するが、
    // 未参加で一覧を見ている側はこの再購読が無いと一生古いままになる。
    const resubscribe = () => socket.emit("voice:subscribe", { channelIds: voiceChannelIds });
    socket.on("connect", resubscribe);
    return () => {
      socket.off("connect", resubscribe);
      socket.off("voice:state", handleVoiceState);
      socket.emit("voice:unsubscribe", { channelIds: voiceChannelIds });
    };
  }, [server?.channels]);

  // チャンネル切替時はモバイルのチャンネル一覧ドロワーだけ閉じる。
  // メンバー一覧はここでリセットしない (2026-12-08 サポートチケット
  // cmxe0hm0n002jwus7wskmqll4: 切替のたびに既定値へ戻ると、閉じたはずの
  // メンバー一覧が何度も開き直して邪魔になるため)。開閉はユーザーの
  // 明示的な操作と localStorage の保存値だけが決める。
  useEffect(() => {
    setShowChannels(false);
  }, [channelId]);

  // D2: メンバー一覧の開閉はユーザーの明示的な操作として覚える。
  // 初回マウント時の useState(defaultMembersOpen) だけがこの値を読む。
  useEffect(() => {
    try {
      window.localStorage.setItem(MEMBERS_OPEN_KEY, showMembers ? "1" : "0");
    } catch {}
  }, [showMembers]);

  useEffect(() => {
    document.body.classList.toggle("mobile-channel-list-open", showChannels);
    return () => {
      document.body.classList.remove("mobile-channel-list-open");
    };
  }, [showChannels]);

  const edgeSwipe = useSwipeFromEdge(() => setShowChannels(true));
  const closeSwipe = useSwipeToClose(() => setShowChannels(false));

  // memberQueryTrimmed は下の自動読み込み effect が使うため、早期 return より
  // 前で定義する（effect と同じくフックより前に置く必要がある）。
  const memberQueryTrimmed = memberQuery.trim();
  // 2026-12-11 React #310 修正：この effect は早期 return より前で呼ぶこと。
  // 以前は return の後ろにあり、server 未取得の初回描画では呼ばれず、
  // server 取得後の描画で初めて呼ばれるため「Rendered more hooks than
  // during the previous render」で落ちていた。effect 本体は未取得時も
  // ガードで即 return するため、前に移しても挙動は変わらない。
  // AI-UI修正 第3波 3-3 (2026-11-27, C-U6): 「もっと見る」が画面内に入ったら
  // IntersectionObserver で次の50件を自動読み込みする。ボタンは読み込み中表示と
  // フォールバックとして残す。検索中は自動読み込みしない。取得中は追加しない。
  useEffect(() => {
    if (memberQueryTrimmed) return;
    if (!(membersTotal > (server?.members?.length ?? 0))) return;
    const el = membersLoadMoreRef.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver((entries) => {
      if (!entries.some((e) => e.isIntersecting)) return;
      if (isValidatingServer) return;
      const loaded = server?.members?.length ?? 0;
      const prev = membersAutoLoadRef.current;
      if (loaded <= prev.count && membersLimit >= prev.limit) return;
      membersAutoLoadRef.current = { limit: membersLimit + 50, count: loaded };
      setMembersLimit((v) => v + 50);
    }, { rootMargin: "200px" });
    io.observe(el);
    return () => io.disconnect();
  }, [memberQueryTrimmed, membersTotal, server?.members?.length, membersLimit, isValidatingServer]);

  if (!server) return <LoadingScreen className="flex-1" />;

  // サーバーが開けない場合や、開いているチャンネルが無くなった場合は描画せず
  // リダイレクトを待つ（server.members などを触って落ちるのを防ぐ）。
  if ((server as any).error) return <LoadingScreen className="flex-1" />;
  if (server.id === serverId && !currentChannel) return <LoadingScreen className="flex-1" />;

  const categories = server.categories || [];
  const uncategorized = server.channels.filter((c: any) => !c.categoryId);
  const serverUnread = unreadByServer.get(serverId) || 0;
  const serverMentions = mentionsByServer.get(serverId) || 0;
  // P2-4: メンバー一覧の検索 (表示名・ユーザー名の部分一致。大文字小文字不問)。
  // 検索時は全件から探す（ページングの先頭50件だけでは後から参加した人が
  // 見つからないため）。表示は50件までに絞り、DOMの肥大化を防ぐ。
  // 検索していない時の表示はページングで取った分だけ。
  const matchesMemberQuery = (m: any) => {
    const q = memberQuery.trim().toLowerCase();
    if (!q) return true;
    return (
      (m.user?.displayName || "").toLowerCase().includes(q) ||
      (m.user?.username || "").toLowerCase().includes(q)
    );
  };
  const memberSearchMatchCount = memberQueryTrimmed ? allMembers.filter(matchesMemberQuery).length : 0;
  // 検索ボックスの表示条件: 虫眼鏡で開いたか、検索語が入っている間。
  const memberSearchOpen = showMemberSearch || !!memberQueryTrimmed;
  const memberListBase = memberQueryTrimmed
    ? allMembers.filter(matchesMemberQuery).slice(0, 50)
    : (server.members || []);
  const onlineMembers = memberListBase.filter((m: any) => !!memberPresence[m.userId]?.online && matchesMemberQuery(m));
  const offlineMembers = memberListBase.filter((m: any) => !memberPresence[m.userId]?.online && matchesMemberQuery(m));
  // ロールなし（特別表示なし）のメンバーはオンライン／オフラインでまとめ、
  // 2セクションの下に1つのグループとして出す（ユーザー要望 2026-11-26）。
  // ヘッダーなし・名前順。オーナーは "owner" キーなので含まれない。
  const noRoleMembers = [...onlineMembers, ...offlineMembers]
    .filter((m: any) => memberGroupKey(m, server.ownerId) === "none")
    .sort((a: any, b: any) =>
      (a.user?.displayName || a.user?.username || "").localeCompare(b.user?.displayName || b.user?.username || "", "ja")
    );
  const onlineShownMembers = onlineMembers.filter((m: any) => memberGroupKey(m, server.ownerId) !== "none");
  const offlineShownMembers = offlineMembers.filter((m: any) => memberGroupKey(m, server.ownerId) !== "none");


  return (
    <div className="discord-surface flex-1 flex overflow-hidden" onTouchStart={edgeSwipe.onTouchStart} onTouchMove={edgeSwipe.onTouchMove} onTouchEnd={edgeSwipe.onTouchEnd}>
      {/* チャンネルリスト */}
      <aside
        onTouchStart={closeSwipe.onTouchStart}
        onTouchMove={closeSwipe.onTouchMove}
        onTouchEnd={closeSwipe.onTouchEnd}
        style={{ "--col-w": `${channelListW.width}px` } as React.CSSProperties}
        className={`fixed inset-y-0 left-0 z-40 w-[86vw] max-w-[320px] bg-secondary flex flex-col border-r border-app transform transition-transform duration-200 md:static md:left-0 md:translate-x-0 md:w-[var(--col-w,240px)] ${showChannels ? "translate-x-0 mobile-channel-drawer-with-rail" : "-translate-x-full md:translate-x-0"}`}>
        <div
          className={`channel-sidebar-header relative ${server.bannerUrl ? "has-banner" : ""}`}
          style={server.bannerUrl && isAllowedPostImageUrl(server.bannerUrl) ? { backgroundImage: `linear-gradient(180deg, rgba(0,0,0,.1), rgba(0,0,0,.65)), ${cssBackgroundUrl(server.bannerUrl)}` } : undefined}
        >
          {/* N-02 (B班 2026-11-24): 本家と同じく名前＋シェブロンのドロップダウン1つ。
              従来のボタン5個（招待・イベント・通知・退出・設定）はメニュー内に集約。
              AI-UI修正 第2波 (2026-11-27): 人数サブ行は本家に無いため常駐させない。
              バナー有りのときだけ2段表示にし、無ければ人数はツールチップに移す。 */}
          <button
            type="button"
            className="min-w-0 flex-1 flex items-center gap-1 text-left"
            onClick={() => { setShowServerMenu((v) => !v); setShowServerMenuNotif(false); }}
            aria-expanded={showServerMenu}
            aria-label="サーバーメニュー"
            title={server.bannerUrl ? "サーバーメニュー" : `サーバーメニュー（${membersTotal}人・${onlineCountAll}人がオンライン）`}
          >
            <span className="min-w-0 flex-1">
              <span className="truncate block">{server.name}</span>
              {server.bannerUrl && (
                <span className="channel-sidebar-header-sub truncate block">
                  {membersTotal}人
                  {onlineCountAll > 0 && <> · <span className="text-emerald-400">{onlineCountAll}人がオンライン</span></>}
                </span>
              )}
            </span>
            <ChevronDown size={16} className={`text-muted shrink-0 transition-transform ${showServerMenu ? "rotate-180" : ""}`} />
          </button>
          <div className="flex items-center gap-1 shrink-0">
            {serverMentions > 0 && (
              <span title={`あなた宛のメンション: ${serverMentions}`} className="bg-red-500 text-white text-[11px] px-1.5 py-0.5 rounded-full animate-scale-in">
                {serverMentions > 99 ? "99+" : serverMentions}
              </span>
            )}
          </div>
          {showServerMenu && (
            <>
              <button type="button" className="fixed inset-0 z-40 cursor-default" aria-label="サーバーメニューを閉じる" onClick={() => { setShowServerMenu(false); setShowServerMenuNotif(false); }} />
              <div className="absolute right-2 top-full mt-1 z-50 w-60 bg-secondary border border-app rounded-lg max-h-[calc(100dvh-5rem)] overflow-y-auto shadow-xl py-1 text-sm" role="menu" onClick={(e) => e.stopPropagation()}>
                <div className="px-3 py-1.5 text-xs text-muted truncate">{server.name}</div>
                <button onClick={() => { setShowServerMenu(false); setShowInvite(true); }} className="w-full text-left px-3 py-1.5 hover:bg-tertiary flex items-center gap-2"><UserPlus size={14} /> 友達を招待</button>
                <button onClick={() => { setShowServerMenu(false); setShowEvents((v) => !v); }} className="w-full text-left px-3 py-1.5 hover:bg-tertiary flex items-center gap-2"><Calendar size={14} /> イベント</button>
                <button onClick={() => setShowServerMenuNotif((v) => !v)} className="w-full text-left px-3 py-1.5 hover:bg-tertiary flex items-center gap-2 justify-between" aria-expanded={showServerMenuNotif}>
                  <span className="flex items-center gap-2">{serverNotifyLevel === "none" ? <BellOff size={14} /> : <Bell size={14} />} 通知設定</span>
                  <ChevronDown size={13} className={showServerMenuNotif ? "rotate-180" : ""} />
                </button>
                {showServerMenuNotif && (
                  <div className="py-1 bg-tertiary/40">
                    <div className="px-3 py-1 text-xs text-muted uppercase">このサーバーの通知</div>
                    {NOTIFY_OPTIONS.map((opt) => (
                      <button key={opt.value} onClick={() => setServerNotifyLevel(opt.value)} className={`w-full text-left pl-9 pr-3 py-1.5 hover:bg-tertiary flex items-center justify-between ${serverNotifyLevel === opt.value ? "text-primary font-medium" : "text-muted"}`}>
                        {opt.label}
                        {serverNotifyLevel === opt.value && <Check size={14} />}
                      </button>
                    ))}
                  </div>
                )}
                <div className="my-1 border-t border-app" />
                {canManageServer && (
                  <button onClick={() => { setShowServerMenu(false); setShowSettings(true); }} className="w-full text-left px-3 py-1.5 hover:bg-tertiary flex items-center gap-2"><Settings size={14} /> サーバー設定</button>
                )}
                {!isOwner && me?.id && (
                  <button onClick={() => { setShowServerMenu(false); leaveServer(); }} className="w-full text-left px-3 py-1.5 hover:bg-red-500/10 text-red-400 flex items-center gap-2"><LogOut size={14} /> サーバーから退出</button>
                )}
              </div>
            </>
          )}
          {showEvents && (
            <>
              <div className="fixed inset-0 z-40" onClick={() => setShowEvents(false)} />
              <div className="absolute right-2 top-full mt-1 z-50 w-72 max-h-[70vh] overflow-y-auto bg-secondary border border-app rounded-lg shadow-xl p-3 text-sm">
                <ServerEventsPanel serverId={server.id} voiceChannels={server.channels.filter((c: any) => c.type === "voice")} canCreate={canManageChannels} />
              </div>
            </>
          )}
        </div>
        {/* B班 2026-11-24: サーバー切替時に一覧がフェードインする（key で
            サーバーごとに描画し直し、スクロール位置も先頭に戻る。本家と同じ見え方）。
            チャンネル切替では key が変わらないため再描画されない。 */}
        <div
          key={serverId}
          className="channel-sidebar flex-1 min-h-0 overflow-y-auto animate-fade-in"
          onContextMenu={(e) => {
            if (!canManageChannels) return;
            e.preventDefault();
            setCtxMenu({ x: e.clientX, y: e.clientY });
          }}
        >
          <UncategorizedChannels channels={uncategorized} serverId={serverId} channelId={channelId}
            canManage={canManageChannels} categories={categories} onMutate={mutateServer} onAdd={() => { setNewChannelType("text"); setNewChannelCategory(null); setShowNewChannel(true); }} unreadByChannel={unreadByChannel}
            mentionsByChannel={mentionsByChannel}
            onMoveChannel={moveChannelTo} voiceParticipantsByChannel={voiceParticipantsByChannelWithSelf}
            serverRoles={server.roles} serverMembers={allMembers}
            notifyLevelByChannel={notifyLevelByChannel} onMarkChannelRead={markChannelReadById} onSetChannelNotify={setChannelNotifyLevelFor} />
          {categories.map((cat: any, i: number) => (
            <CategoryGroup key={cat.id} category={cat} channels={server.channels.filter((c: any) => c.categoryId === cat.id)}
              serverId={serverId} channelId={channelId} canManage={canManageChannels}
              onAdd={() => { setNewChannelType("text"); setNewChannelCategory(cat.id); setShowNewChannel(true); }}
              categories={categories} onMutate={mutateServer} index={i} unreadByChannel={unreadByChannel}
              mentionsByChannel={mentionsByChannel}
              onMoveChannel={moveChannelTo} onReorderCategory={reorderCategories} voiceParticipantsByChannel={voiceParticipantsByChannelWithSelf}
              collapsed={collapsedCategories.has(cat.id)} onToggleCollapsed={() => toggleCategoryCollapsed(cat.id)}
              serverRoles={server.roles} serverMembers={allMembers}
              notifyLevelByChannel={notifyLevelByChannel} onMarkChannelRead={markChannelReadById} onSetChannelNotify={setChannelNotifyLevelFor} />
          ))}
          {/* P1-8: カテゴリ追加のインライン入力 (右クリックメニューから開く) */}
          {showAddCategory && canManageChannels && (
            <div className="flex items-center gap-1.5 px-2 py-1.5" data-no-thread-link>
              <FolderPlus size={14} className="text-muted shrink-0" />
              <input
                autoFocus
                value={newCategoryName}
                onChange={(e) => setNewCategoryName(e.target.value.slice(0, 50))}
                onKeyDown={(e) => { if (e.nativeEvent.isComposing) return; if (e.key === "Enter") submitAddCategory(); if (e.key === "Escape") { setShowAddCategory(false); setNewCategoryName(""); } }}
                placeholder="カテゴリ名"
                className="input flex-1 min-w-0 py-1 text-sm"
              />
              <button onClick={submitAddCategory} disabled={!newCategoryName.trim() || creatingCategory} className="text-xs px-2 py-1 rounded accent-bg text-white disabled:opacity-50 shrink-0">追加</button>
              <button onClick={() => { setShowAddCategory(false); setNewCategoryName(""); }} className="text-muted hover:text-primary px-1 shrink-0" aria-label="キャンセル">✕</button>
            </div>
          )}
          {/* AI-UI修正 第3波 3-3 (2026-11-27, C-U3): カテゴリ追加を右クリック頼みに
              しないため、一覧下部に常駐ボタン（管理権限者のみ。入力中は隠す）。 */}
          {canManageChannels && !showAddCategory && (
            <button type="button" onClick={() => setShowAddCategory(true)} className="w-full text-left px-2 py-1.5 text-sm text-muted hover:text-primary flex items-center gap-1.5">
              <FolderPlus size={14} className="shrink-0" /> カテゴリを追加
            </button>
          )}
        </div>
        <VoiceUserPanel />
      </aside>

      {ctxMenu && (
        <SidebarContextMenu
          x={ctxMenu.x} y={ctxMenu.y}
          onClose={() => setCtxMenu(null)}
          onAddCategory={() => { setCtxMenu(null); setShowAddCategory(true); }}
          onAddChannel={(type) => { setCtxMenu(null); setNewChannelType(type); setNewChannelCategory(null); setShowNewChannel(true); }}
        />
      )}

      {showChannels && <button className="fixed inset-0 z-30 bg-black/50 md:hidden" onClick={() => setShowChannels(false)} aria-label="チャンネル一覧を閉じる" />}

      {/* D4: チャンネル一覧の幅リサイズハンドル（デスクトップのみ。ドラッグで幅を変更） */}
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="チャンネル一覧の幅を変更"
        title="ドラッグで幅を変更"
        onMouseDown={(e) => channelListW.onResizeStart(e, "right")}
        className="hidden md:block w-1.5 shrink-0 cursor-col-resize hover:bg-[color-mix(in_srgb,var(--accent)_45%,transparent)] active:bg-[color-mix(in_srgb,var(--accent)_60%,transparent)]"
      />

      {/* メイン */}
      {isForum ? (
        <ForumPanel serverId={serverId} channelId={channelId} channelName={currentChannel?.name || ""} channel={currentChannel} />
      ) : isVoice ? (
        <VoiceChannelPanel channelId={channelId} channelName={currentChannel.name} channel={currentChannel} channelNotifyLevel={channelNotifyLevel} onChannelNotify={setChannelNotifyLevel} serverId={serverId} meId={meId} meName={meName} setShowChannels={setShowChannels} meDisplayName={meData?.displayName || meName} meAvatarUrl={meData?.avatarUrl || (session?.user as any)?.image || null} mutateReadStates={mutateReadStates} memberPresence={memberPresence} memberActivities={memberActivities} voiceParticipants={voiceParticipantsByChannelWithSelf[channelId] || []}
          members={allMembers} membersTotal={membersTotal} channels={server.channels} canManageMessages={channelCanManageMessages} canSendMessages={channelCanSend} canBypassSlowmode={canPostAnnouncement} canSpecialMention={canSpecialMention}
          serverRoles={server.roles} ownerId={server.ownerId} friendIds={friendIds} blockedUserIds={blockedUserIds}
          canKick={canKick} canBan={canBan} canTimeout={canTimeout} canManageRoles={canManageRoles} myTopRolePosition={myTopRolePosition}
          kickMember={kickMember} banMember={banMember} timeoutMember={timeoutMember} clearTimeout={clearTimeout_}
          assignRole={assignRole} unassignRole={unassignRole} />
      ) : (
        <TextChannelPanel initialReadAt={readStates?.channels?.find((c: any) => c.channelId === channelId)?.lastReadAt || null} channelId={channelId} channelName={currentChannel?.name} channel={currentChannel} channelNotifyLevel={channelNotifyLevel} onChannelNotify={setChannelNotifyLevel} showMembers={showMembers} setShowMembers={setShowMembers} setShowChannels={setShowChannels} canManageChannels={canManageChannels}
          serverId={serverId} members={allMembers} membersTotal={membersTotal} channels={server.channels} canManageMessages={channelCanManageMessages} canSendMessages={channelCanSend} announcementReadOnly={channelAnnouncementReadOnly} canBypassSlowmode={canPostAnnouncement} canSpecialMention={canSpecialMention}
          onOpenGame={(gameId: string | null) => setGamePanel({ open: true, gameId })}
          onSeen={() => mutateReadStates()}
          mutateReadStates={mutateReadStates}
          mutateServer={mutateServer} memberPresence={memberPresence} memberActivities={memberActivities}
          serverRoles={server.roles} ownerId={server.ownerId} friendIds={friendIds}
          canKick={canKick} canBan={canBan} canTimeout={canTimeout} canManageRoles={canManageRoles} myTopRolePosition={myTopRolePosition}
          kickMember={kickMember} banMember={banMember} timeoutMember={timeoutMember} clearTimeout={clearTimeout_}
          assignRole={assignRole} unassignRole={unassignRole} />
      )}

      {/* メンバー */}
      {showMembers && !isVoice && (
        <>
        {/* D4: メンバー一覧の幅リサイズハンドル（デスクトップのみ。ドラッグで幅を変更） */}
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="メンバー一覧の幅を変更"
          title="ドラッグで幅を変更"
          onMouseDown={(e) => memberListW.onResizeStart(e, "left")}
          className="hidden md:block w-1.5 shrink-0 cursor-col-resize hover:bg-[color-mix(in_srgb,var(--accent)_45%,transparent)] active:bg-[color-mix(in_srgb,var(--accent)_60%,transparent)]"
        />
        <aside style={{ "--col-w": `${memberListW.width}px` } as React.CSSProperties} className={`${showMembers ? "translate-x-0 md:block" : "translate-x-full md:hidden"} member-panel fixed inset-y-0 right-0 z-40 w-[88vw] max-w-[320px] bg-secondary border-l border-app overflow-y-auto transition-transform duration-200 md:static md:w-[var(--col-w,240px)]`}>
          <div className="member-section-title flex items-center justify-between">
            <span>メンバー — {membersTotal}</span>
            <button
              type="button"
              onClick={() => {
                if (memberSearchOpen) { setShowMemberSearch(false); setMemberQuery(""); }
                else setShowMemberSearch(true);
              }}
              className="text-muted hover:text-primary p-0.5 rounded"
              title={memberSearchOpen ? "メンバー検索を閉じる" : "メンバーを検索"}
              aria-label={memberSearchOpen ? "メンバー検索を閉じる" : "メンバーを検索"}
              aria-expanded={memberSearchOpen}
            >
              {memberSearchOpen ? <X size={14} /> : <Search size={14} />}
            </button>
          </div>
          {/* P2-4: メンバー検索 (表示名・ユーザー名)。虫眼鏡で開いたときだけ出す。 */}
          {memberSearchOpen && (
          <div className="px-2 pb-2">
            <input
              autoFocus
              className="input w-full !py-1.5 text-sm"
              placeholder="メンバーを検索…"
              value={memberQuery}
              onChange={(e) => setMemberQuery(e.target.value)}
              aria-label="メンバーを検索"
            />
            {memberQueryTrimmed && memberSearchMatchCount > 50 && (
              <div className="text-xs text-muted mt-1">検索結果は最初の50件まで表示しています（{memberSearchMatchCount}件一致）</div>
            )}
          </div>
          )}
          {onlineShownMembers.length > 0 && (
          <MemberSection
            title={`オンライン — ${memberQueryTrimmed ? onlineMembers.length : onlineCountAll}`}
            members={onlineMembers}
            memberPresence={memberPresence}
            memberActivities={memberActivities}
            canKick={canKick}
            canBan={canBan}
            canTimeout={canTimeout}
            canManageRoles={canManageRoles}
            myTopRolePosition={myTopRolePosition}
            serverRoles={server.roles}
            friendIds={friendIds}
            kickMember={kickMember}
            banMember={banMember}
            timeoutMember={timeoutMember}
            clearTimeout={clearTimeout_}
            assignRole={assignRole}
            unassignRole={unassignRole}
            ownerId={server.ownerId}
            meId={meId}
            hideNoneGroup
          />
          )}
          {offlineShownMembers.length > 0 && (
          <MemberSection
            title={`オフライン — ${memberQueryTrimmed ? offlineMembers.length : Math.max(0, membersTotal - onlineCountAll)}`}
            members={offlineMembers}
            memberPresence={memberPresence}
            memberActivities={memberActivities}
            canKick={canKick}
            canBan={canBan}
            canTimeout={canTimeout}
            canManageRoles={canManageRoles}
            myTopRolePosition={myTopRolePosition}
            serverRoles={server.roles}
            friendIds={friendIds}
            kickMember={kickMember}
            banMember={banMember}
            timeoutMember={timeoutMember}
            clearTimeout={clearTimeout_}
            assignRole={assignRole}
            unassignRole={unassignRole}
            ownerId={server.ownerId}
            meId={meId}
            dimOffline
            hideNoneGroup
          />
          )}
          {/* ロールなしのメンバーはオンライン／オフラインをまとめ、ヘッダーなしで出す。 */}
          {noRoleMembers.length > 0 && (
            <div className="space-y-0.5">
              {noRoleMembers.map((m: any) => (
                <MemberRow key={m.id} member={m} presence={memberPresence[m.userId]} activity={memberActivities?.[m.userId]?.[0]} activities={memberActivities?.[m.userId] || []} dimOffline
                  canKick={canKick} canBan={canBan} canTimeout={canTimeout} canManageRoles={canManageRoles}
                  myTopRolePosition={myTopRolePosition} serverRoles={server.roles} isFriend={friendIds?.has(m.userId)}
                  kickMember={kickMember} banMember={banMember} timeoutMember={timeoutMember} clearTimeout={clearTimeout_}
                  assignRole={assignRole} unassignRole={unassignRole}
                  ownerId={server.ownerId} meId={meId} />
              ))}
            </div>
          )}
          {/* 2026-11-24 日次 #4: メンバーは50件ずつ読み込む。 */}
          {!memberQueryTrimmed && membersTotal > (server.members?.length ?? 0) && (
            <div ref={membersLoadMoreRef} className="px-2 py-3">
              <button type="button" className="btn-ghost w-full text-sm" disabled={isValidatingServer} onClick={() => setMembersLimit((v) => v + 50)}>
                {isValidatingServer ? "読み込み中…" : `もっと見る（残り${membersTotal - (server.members?.length ?? 0)}人）`}
              </button>
            </div>
          )}
        </aside>
        </>
      )}

      {showMembers && <button className="fixed inset-0 z-30 bg-black/50 md:hidden" onClick={() => setShowMembers(false)} aria-label="メンバー一覧を閉じる" />}

      {showInvite && <ServerInviteModal serverId={serverId} onClose={() => setShowInvite(false)} />}
      {/* 伝言ゲームのパネル (作成・ロビー・進行・発表)。 */}
      {gamePanel.open && (
        <GamePanel
          channelId={channelId}
          gameId={gamePanel.gameId}
          onClose={() => {
            setGamePanel({ open: false, gameId: null });
            // パネルを閉じたら ?game= も消す (残っているとリロードで
            // パネルが再オープンしてしまう)。
            try {
              const url = new URL(window.location.href);
              if (url.searchParams.has("game")) {
                url.searchParams.delete("game");
                window.history.replaceState(null, "", url.pathname + url.search + url.hash);
              }
            } catch {}
          }}
          // ロビー待機 (最小化): パネルを閉じて投稿を見に行く。ゲームからは
          // 抜けない (game:leave を送らない)。始まったらフロート経由で戻る。
          onMinimize={(gid) => {
            setGamePanel({ open: false, gameId: null });
            startGameWait({ gameId: gid, channelId, serverId, meId });
          }}
        />
      )}
      {showSettings && (
        <ServerSettingsModal server={server} allMembers={allMembers} onClose={() => setShowSettings(false)} onSaved={() => mutateServer()} />
      )}

      {/* P1-8: 退出・キック・BAN の確認モーダル (confirm() の置き換え) */}
      {confirmState && (
        <ConfirmModal
          title={confirmState.title}
          message={confirmState.message}
          confirmLabel={confirmState.confirmLabel}
          onConfirm={() => { const fn = confirmState.onConfirm; setConfirmState(null); fn(); }}
          onCancel={() => setConfirmState(null)}
        />
      )}

      {showNewChannel && (
        <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50" onClick={() => { setShowNewChannel(false); setNewChannelPrivate(false); }}>
          <div className="card w-96" onClick={(e) => e.stopPropagation()}>
            <h3 className="font-bold mb-3">新しい{newChannelType === "voice" ? "ボイス" : newChannelType === "forum" ? "フォーラム" : newChannelType === "stage" ? "ステージ" : "テキスト"}チャンネルを作成</h3>
            {/* U-13: チャンネル種類の選択。作成 API は従来の createChannel を
                そのまま流用する (newChannelType を送るだけ)。 */}
            <div className="grid grid-cols-2 gap-2 mb-3" role="group" aria-label="チャンネルの種類">
              {([["text", "テキスト", Hash], ["voice", "ボイス", Volume2], ["forum", "フォーラム", MessagesSquare], ["stage", "ステージ", Megaphone]] as const).map(([value, label, Icon]) => (
                <button
                  key={value}
                  type="button"
                  onClick={() => { setNewChannelType(value); setNewChannelName((n) => normalizeChannelName(n, value === "voice" ? "voice" : "text")); }}
                  aria-pressed={newChannelType === value}
                  className={`flex items-center gap-2 px-3 py-2 rounded-lg text-sm font-medium ${newChannelType === value ? "accent-bg text-white" : "bg-tertiary text-primary hover:bg-tertiary/70"}`}
                >
                  <Icon size={15} /> {label}
                </button>
              ))}
            </div>
            <div className="relative mb-3">
              {newChannelType === "text" ? (
                <Hash size={15} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted pointer-events-none" />
              ) : newChannelType === "voice" ? (
                <Volume2 size={15} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted pointer-events-none" />
              ) : newChannelType === "forum" ? (
                <MessagesSquare size={15} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted pointer-events-none" />
              ) : (
                <Megaphone size={15} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted pointer-events-none" />
              )}
              <input
                className="input pl-8"
                placeholder="チャンネル名"
                value={newChannelName}
                onChange={(e) => setNewChannelName(normalizeChannelName(e.target.value, newChannelType === "voice" ? "voice" : "text"))}
                autoFocus
              />
            </div>
            <label className="flex items-center gap-2 text-sm mb-3 cursor-pointer">
              <input type="checkbox" checked={newChannelPrivate} onChange={(e) => setNewChannelPrivate(e.target.checked)} />
              非公開チャンネルにする
            </label>
            <div className="flex gap-2 justify-end">
              <button className="btn-ghost" onClick={() => { setShowNewChannel(false); setNewChannelPrivate(false); }}>キャンセル</button>
              <button className="btn" onClick={createChannel} disabled={!newChannelName.trim() || creatingChannel}>作成</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// 右クリックの空白コンテキストメニュー(カテゴリ/チャンネル追加)
function SidebarContextMenu({ x, y, onClose, onAddCategory, onAddChannel }: any) {
  useEffect(() => {
    const close = () => onClose();
    window.addEventListener("click", close);
    window.addEventListener("scroll", close, true);
    return () => { window.removeEventListener("click", close); window.removeEventListener("scroll", close, true); };
  }, [onClose]);
  // メニューが画面外にはみ出さないよう軽く補正（左右・上下とも）
  const menuW = 200;
  const menuH = 216;
  const left = Math.min(x, (typeof window !== "undefined" ? window.innerWidth : 9999) - menuW - 8);
  const top = Math.max(8, Math.min(y, (typeof window !== "undefined" ? window.innerHeight : 9999) - menuH - 8));
  return (
    <div
      className="fixed bg-secondary border border-app rounded-lg shadow-xl z-50 py-1 text-sm w-[200px]"
      style={{ left, top }}
      onClick={(e) => e.stopPropagation()}
    >
      <button onClick={() => onAddChannel("text")} className="w-full text-left px-3 py-1.5 hover:bg-tertiary flex items-center gap-2"><Hash size={13} /> テキストチャンネルを追加</button>
      <button onClick={() => onAddChannel("voice")} className="w-full text-left px-3 py-1.5 hover:bg-tertiary flex items-center gap-2"><Volume2 size={13} /> ボイスチャンネルを追加</button>
      <button onClick={() => onAddChannel("forum")} className="w-full text-left px-3 py-1.5 hover:bg-tertiary flex items-center gap-2"><MessagesSquare size={13} /> フォーラムチャンネルを追加</button>
      <button onClick={() => onAddChannel("stage")} className="w-full text-left px-3 py-1.5 hover:bg-tertiary flex items-center gap-2"><Megaphone size={13} /> ステージチャンネルを追加</button>
      <div className="border-t border-app my-1" />
      <button onClick={onAddCategory} className="w-full text-left px-3 py-1.5 hover:bg-tertiary flex items-center gap-2"><FolderPlus size={13} /> カテゴリを追加</button>
    </div>
  );
}

function parseDragData(e: React.DragEvent): { kind: "channel" | "category"; id: string; categoryId?: string | null; position?: number } | null {
  try {
    const raw = e.dataTransfer.getData("application/json");
    if (!raw) return null;
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

// 未分類チャンネル: 見出しなしでトップレベルに表示
// P1-8: ネイティブ confirm() / prompt() の置き換え用確認モーダル。
// チャンネル・カテゴリの削除は各行コンポーネント内でこれを使う。
// 退出・キック・BAN は親コンポーネントの confirmState 経由で同じモーダルを使う。
function ConfirmModal({ title, message, confirmLabel = "削除", onConfirm, onCancel }: { title: string; message: string; confirmLabel?: string; onConfirm: () => void; onCancel: () => void }) {
  return (
    <div className="fixed inset-0 z-[100] bg-black/60 flex items-center justify-center p-4" onClick={onCancel}>
      <div className="card w-full max-w-sm" onClick={(e) => e.stopPropagation()}>
        <h3 className="font-bold mb-2">{title}</h3>
        {message && <p className="text-sm text-muted mb-4">{message}</p>}
        <div className="flex gap-2 justify-end">
          <button className="btn-ghost" onClick={onCancel}>キャンセル</button>
          <button className="btn bg-red-500 hover:bg-red-600" onClick={onConfirm}>{confirmLabel}</button>
        </div>
      </div>
    </div>
  );
}

function UncategorizedChannels({ channels, serverId, channelId, canManage, categories, onMutate, onAdd, unreadByChannel, mentionsByChannel, onMoveChannel, voiceParticipantsByChannel, serverRoles, serverMembers, notifyLevelByChannel, onMarkChannelRead, onSetChannelNotify }: any) {
  const [dragOver, setDragOver] = useState(false);
  if (channels.length === 0 && !canManage) return null;
  return (
    <div
      className={`rounded transition-colors ${dragOver ? "bg-tertiary/40" : ""}`}
      onDragOver={(e) => { if (!canManage) return; e.preventDefault(); setDragOver(true); }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => {
        if (!canManage) return;
        e.preventDefault();
        setDragOver(false);
        const data = parseDragData(e);
        if (!data || data.kind !== "channel") return;
        const maxPos = channels.length ? Math.max(...channels.map((c: any) => c.position ?? 0)) : -1;
        onMoveChannel(data.id, null, maxPos + 1);
      }}
    >
      {/* U-13: 未分類欄にも＋ボタンを置く（管理権限者のみ。右クリック以外で
          未分類チャンネルを作れるようにする）。 */}
      {canManage && (
        <div className="channel-category-heading group">
          <span className="truncate">未分類</span>
          <button onClick={(e) => { e.stopPropagation(); onAdd(); }} className="hover:text-primary shrink-0" title="チャンネル追加" aria-label="未分類にチャンネルを追加"><Plus size={14} /></button>
        </div>
      )}
      {channels.map((c: any, i: number) => (
        <ChannelRow key={c.id} channel={c} serverId={serverId} channelId={channelId} canManage={canManage} categories={categories} onMutate={onMutate} index={i} siblings={channels} unread={unreadByChannel.get(c.id) || 0} mentions={mentionsByChannel?.get(c.id) || 0} onMoveChannel={onMoveChannel} voiceParticipants={voiceParticipantsByChannel?.[c.id] || []} serverRoles={serverRoles} serverMembers={serverMembers} notifyLevel={notifyLevelByChannel?.get(c.id) || "all"} onMarkChannelRead={onMarkChannelRead} onSetChannelNotify={onSetChannelNotify} />
      ))}
    </div>
  );
}

function CategoryGroup({ category, channels, serverId, channelId, canManage, onAdd, categories, onMutate, index, unreadByChannel, mentionsByChannel, onMoveChannel, onReorderCategory, voiceParticipantsByChannel, collapsed, onToggleCollapsed, serverRoles, serverMembers, notifyLevelByChannel, onMarkChannelRead, onSetChannelNotify }: any) {
  const [dragOver, setDragOver] = useState(false);
  // P1-8: カテゴリ名の変更は prompt() ではなくインライン入力で行う。
  const [renaming, setRenaming] = useState(false);
  const [renameValue, setRenameValue] = useState(category.name);
  const [confirmDelete, setConfirmDelete] = useState(false);
  // AI-UI修正 第2波 (2026-11-27): 名前変更・削除は見出しのホバーボタンではなく
  // 右クリックメニューから行う。
  const [catCtxMenu, setCatCtxMenu] = useState<{ x: number; y: number } | null>(null);
  const saveRename = async () => {
    const name = renameValue.trim();
    setRenaming(false);
    if (!name || name === category.name) return;
    const res = await fetch(`/api/servers/${serverId}/categories/${category.id}`, {
      method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name }),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: (data as any)?.error || "カテゴリ名の変更に失敗しました。", kind: "discord" } }));
      return;
    }
    onMutate();
  };
  const remove = async () => {
    setConfirmDelete(false);
    // 2026-11-22 日次 #2: 失敗を無言にしない（チャンネル削除と同じ形）。
    try {
      const res = await fetch(`/api/servers/${serverId}/categories/${category.id}`, { method: "DELETE" });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: (data as any)?.error || "カテゴリの削除に失敗しました。", kind: "discord" } }));
        return;
      }
    } catch {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "カテゴリの削除に失敗しました。", kind: "discord" } }));
      return;
    }
    onMutate();
  };

  const handleDrop = (e: React.DragEvent) => {
    if (!canManage) return;
    e.preventDefault();
    setDragOver(false);
    const data = parseDragData(e);
    if (!data) return;
    if (data.kind === "category") {
      if (data.id === category.id) return;
      onReorderCategory({ id: data.id, position: data.position }, category);
    } else if (data.kind === "channel") {
      const maxPos = channels.length ? Math.max(...channels.map((c: any) => c.position ?? 0)) : -1;
      onMoveChannel(data.id, category.id, maxPos + 1);
    }
  };

  // このカテゴリに未読/自分宛メンションのあるチャンネルが1つでもあれば、
  // 折りたたんでいても見落とさないよう見出しに小さくバッジを出す
  const categoryUnread = channels.some((c: any) => (unreadByChannel.get(c.id) || 0) > 0);
  // B班 2026-11-24: 折りたたみ時のメンション合計（本家は折りたたんだカテゴリにも
  // 赤いメンションバッジを出す）。未読だけなら名前を白く＋白ピルで示す。
  const categoryMentions = channels.reduce((n: number, c: any) => n + (mentionsByChannel?.get(c.id) || 0), 0);

  return (
    <div className={`rounded transition-colors ${dragOver ? "bg-tertiary/40" : ""}`}
      onDragOver={(e) => { if (!canManage) return; e.preventDefault(); setDragOver(true); }}
      onDragLeave={() => setDragOver(false)}
      onDrop={handleDrop}
    >
      <div
        className={`channel-category-heading group cursor-pointer ${collapsed ? "collapsed" : ""}`}
        draggable={canManage}
        onClick={onToggleCollapsed}
        onContextMenu={(e) => {
          if (!canManage) return;
          e.preventDefault();
          e.stopPropagation();
          setCatCtxMenu({ x: e.clientX, y: e.clientY });
        }}
        onDragStart={(e) => {
          e.dataTransfer.setData("application/json", JSON.stringify({ kind: "category", id: category.id, position: category.position ?? index }));
          e.dataTransfer.effectAllowed = "move";
        }}
      >
        <span className="truncate flex items-center gap-1">
          <ChevronDown size={11} className="chev opacity-70" />
          {renaming ? (
            <input
              autoFocus
              value={renameValue}
              onChange={(e) => setRenameValue(e.target.value.slice(0, 50))}
              onClick={(e) => e.stopPropagation()}
              onKeyDown={(e) => { e.stopPropagation(); if (e.nativeEvent.isComposing) return; if (e.key === "Enter") saveRename(); if (e.key === "Escape") { setRenaming(false); setRenameValue(category.name); } }}
              onBlur={() => { setRenaming(false); setRenameValue(category.name); }}
              className="input min-w-0 flex-1 py-0.5 px-1.5 text-xs"
            />
          ) : (
            // B班 2026-11-24: 折りたたみ中に未読があれば名前を白太字にする（本家と同じ）。
            <span className={`truncate ${collapsed && categoryUnread ? "text-primary font-semibold" : ""}`}>{category.name}</span>
          )}
          {/* B班 2026-11-24: 折りたたみ中の未読は白ピル（丸ドットから本家のピル形に変更）。 */}
          {collapsed && categoryUnread && <span className="w-1 h-2 rounded-full bg-white shrink-0" aria-label="未読あり" />}
        </span>
        <div className="flex items-center gap-1.5 shrink-0">
          {/* B班 2026-11-24: 折りたたみ中にメンションがあれば赤バッジで件数を出す。 */}
          {collapsed && categoryMentions > 0 && (
            <span className="row-badge animate-scale-in leading-4 h-4 inline-flex items-center" title={`あなた宛のメンション ${categoryMentions}件`}>
              @{categoryMentions > 99 ? "99+" : categoryMentions}
            </span>
          )}
          {canManage && (
            <>
              {/* 見出しには + (チャンネル追加) だけ。名前変更・削除は右クリックメニューへ。 */}
              <button onClick={(e) => { e.stopPropagation(); onAdd(); }} className="hover:text-primary" title="チャンネル追加" aria-label="チャンネル追加"><Plus size={14} /></button>
              {/* AI-UI修正 第3波 3-3 (2026-11-27, C-U3): タッチ端末では右クリックが
                  使えないため、右クリックメニューと同じ内容を開く … ボタン。
                  デスクトップではホバー時のみ表示（hover 対応端末のみ opacity-0）。 */}
              <button onClick={(e) => { e.stopPropagation(); const r = e.currentTarget.getBoundingClientRect(); setCatCtxMenu({ x: r.left, y: r.bottom + 2 }); }} className="hover:text-primary [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 focus-visible:opacity-100" title="カテゴリメニュー" aria-label="カテゴリメニュー"><MoreHorizontal size={14} /></button>
            </>
          )}
        </div>
      </div>
      {catCtxMenu && createPortal(
        <>
          <button className="fixed inset-0 z-40 cursor-default" onClick={() => setCatCtxMenu(null)} aria-label="メニューを閉じる" />
          <div
            className="fixed z-50 w-48 bg-secondary border border-app rounded-lg shadow-xl py-1 text-sm"
            style={{
              top: Math.max(8, Math.min(catCtxMenu.y, window.innerHeight - 120 - 8)),
              left: Math.max(8, Math.min(catCtxMenu.x, window.innerWidth - 192 - 8)),
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <button onClick={() => { setCatCtxMenu(null); setRenameValue(category.name); setRenaming(true); }} className="w-full text-left px-3 py-1.5 hover:bg-tertiary flex items-center gap-2"><Pencil size={13} /> 名前を変更</button>
            <button onClick={() => { setCatCtxMenu(null); setConfirmDelete(true); }} className="w-full text-left px-3 py-1.5 hover:bg-tertiary text-red-400 flex items-center gap-2"><Trash2 size={13} /> カテゴリを削除</button>
            <button onClick={() => { setCatCtxMenu(null); onAdd(); }} className="w-full text-left px-3 py-1.5 hover:bg-tertiary flex items-center gap-2"><Plus size={13} /> チャンネルを作成</button>
          </div>
        </>,
        document.body,
      )}
      {!collapsed && channels.map((c: any, i: number) => (
        <ChannelRow key={c.id} channel={c} serverId={serverId} channelId={channelId} canManage={canManage} categories={categories} onMutate={onMutate} index={i} siblings={channels} unread={unreadByChannel.get(c.id) || 0} mentions={mentionsByChannel?.get(c.id) || 0} onMoveChannel={onMoveChannel} voiceParticipants={voiceParticipantsByChannel?.[c.id] || []} serverRoles={serverRoles} serverMembers={serverMembers} notifyLevel={notifyLevelByChannel?.get(c.id) || "all"} onMarkChannelRead={onMarkChannelRead} onSetChannelNotify={onSetChannelNotify} />
      ))}
      {confirmDelete && (
        <ConfirmModal
          title="カテゴリを削除"
          message={`カテゴリ「${category.name}」を削除しますか? 中のチャンネルは未分類に戻ります。`}
          onConfirm={remove}
          onCancel={() => setConfirmDelete(false)}
        />
      )}
    </div>
  );
}

function ChannelRow({ channel, serverId, channelId, canManage, categories, onMutate, index, siblings, unread, mentions = 0, onMoveChannel, voiceParticipants = [], serverRoles, serverMembers, notifyLevel = "all", onMarkChannelRead, onSetChannelNotify }: any) {
  const [menuOpen, setMenuOpen] = useState(false);
  // AI-UI修正 第3波 3-3 (2026-11-27): ボイス参加者「他N人」のタップ展開用。
  const [showAllVoiceParticipants, setShowAllVoiceParticipants] = useState(false);
  useEffect(() => { if (voiceParticipants.length <= 5) setShowAllVoiceParticipants(false); }, [voiceParticipants.length]);
  const [showPermModal, setShowPermModal] = useState(false);
  const [showSettingsModal, setShowSettingsModal] = useState(false);
  // B班 2026-11-24: ホバー時の招待ボタンが開く招待モーダル。
  const [showInvite, setShowInvite] = useState(false);
  // B班 2026-11-24: クリック直後に行を選択表示にする（遷移完了を待たない）。
  // channelId が変わったら本物の選択状態に譲る。
  const [pending, setPending] = useState(false);
  useEffect(() => { setPending(false); }, [channelId]);
  // B班 2026-11-24: ドラッグ中の挿入位置（行の上半分/下半分で判定）。
  const [dropPos, setDropPos] = useState<null | "before" | "after">(null);
  const voice = channel.type === "voice" || channel.type === "stage";
  // P1-8: チャンネル名の変更は prompt() ではなくインライン入力で行う。
  const [renaming, setRenaming] = useState(false);
  const [renameValue, setRenameValue] = useState(channel.name);
  const [confirmDelete, setConfirmDelete] = useState(false);
  // チャンネル行「…」メニューの配置：サイドバー下部では absolute 配置だと
  // スクロール領域の下端で切れるため、body へポータルして fixed 配置にする。
  // 位置は「…」ボタンの矩形から測り、ビューポート内にクランプする。
  const menuBtnRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [menuPos, setMenuPos] = useState<{ top: number; left: number } | null>(null);
  useLayoutEffect(() => {
    if (!menuOpen) return;
    const update = () => {
      const btn = menuBtnRef.current;
      if (!btn) return;
      const r = btn.getBoundingClientRect();
      const h = menuRef.current?.offsetHeight || 360;
      const top = Math.max(8, Math.min(r.bottom + 2, window.innerHeight - h - 8));
      const left = Math.max(8, Math.min(r.right - 168, window.innerWidth - 176));
      setMenuPos({ top, left });
    };
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, [menuOpen]);
  // 外側クリック（透明オーバーレイ）と Esc で閉じる。
  useEffect(() => {
    if (!menuOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setMenuOpen(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [menuOpen]);

  // D2: チャンネル行の右クリックメニュー（一般ユーザー向け。管理者向けの
  // 「…」メニューとは別）。Esc で閉じる。
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number } | null>(null);
  const [showNotifySub, setShowNotifySub] = useState(false);
  useEffect(() => {
    if (!ctxMenu) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { setCtxMenu(null); setShowNotifySub(false); } };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [ctxMenu]);
  const copyText = async (text: string, done: string) => {
    try {
      await navigator.clipboard.writeText(text);
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: done, kind: "discord" } }));
    } catch {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "コピーに失敗しました。", kind: "discord" } }));
    }
  };

  const saveRename = async () => {
    const input = renameValue.trim();
    setRenaming(false);
    if (!input || input === channel.name) return;
    const name = normalizeChannelName(input, voice ? "voice" : "text");
    if (!name) return;
    const res = await fetch(`/api/servers/${serverId}/channels/${channel.id}`, {
      method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name }),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: (data as any)?.error || "チャンネル名の変更に失敗しました。", kind: "discord" } }));
      return;
    }
    onMutate();
  };
  const moveTo = async (categoryId: string | null) => {
    setMenuOpen(false);
    try {
      const res = await fetch(`/api/servers/${serverId}/channels/${channel.id}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ categoryId }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: (data as any)?.error || "チャンネルの移動に失敗しました。", kind: "discord" } }));
        return;
      }
    } catch {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "チャンネルの移動に失敗しました。", kind: "discord" } }));
      return;
    }
    onMutate();
  };
  const remove = async () => {
    setMenuOpen(false);
    setConfirmDelete(false);
    try {
      const res = await fetch(`/api/servers/${serverId}/channels/${channel.id}`, { method: "DELETE" });
      if (res.ok) onMutate();
      else {
        const data = await res.json().catch(() => ({}));
        window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: (data as any)?.error || "チャンネルの削除に失敗しました。", kind: "discord" } }));
      }
    } catch {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "チャンネルの削除に失敗しました。", kind: "discord" } }));
    }
  };

  // Discord風: 背景を塗るのではなく「白いピル + 太字」で未読を表現し、選択中は strong 背景
  // B班 2026-11-24: 選択は pathname 由来の channelId が基本だが、クリック直後は
  // pending で先に光らせる（サーバー切替と同じ楽観表示）。
  const isActive = channel.id === channelId || pending;
  const isUnread = unread > 0 && !isActive;

  // P1-8: 名前変更中はインライン入力行を出す (Lightbox を開くリンクとは別表示)。
  if (renaming) {
    return (
      <div className="channel-row-wrap">
        <div className="flex items-center gap-1.5 px-2 py-1">
          {voice ? <Volume2 size={18} className="shrink-0 opacity-70" /> : channel.type === "forum" ? <MessagesSquare size={18} className="shrink-0 opacity-70" /> : <Hash size={18} className="shrink-0 opacity-70" />}
          <input
            autoFocus
            value={renameValue}
            onChange={(e) => setRenameValue(e.target.value.slice(0, 50))}
            onKeyDown={(e) => { if (e.nativeEvent.isComposing) return; if (e.key === "Enter") saveRename(); if (e.key === "Escape") { setRenaming(false); setRenameValue(channel.name); } }}
            className="input flex-1 min-w-0 py-1 text-sm"
          />
          <button onClick={saveRename} disabled={!renameValue.trim()} className="text-xs px-2 py-1 rounded accent-bg text-white disabled:opacity-50 shrink-0">保存</button>
          <button onClick={() => { setRenaming(false); setRenameValue(channel.name); }} className="text-muted hover:text-primary px-1 shrink-0" aria-label="キャンセル">✕</button>
        </div>
      </div>
    );
  }

  return (
    <div
      className={`channel-row-wrap group ${isUnread ? "is-unread" : ""}`}
      draggable={canManage}
      onDragStart={(e) => {
        e.dataTransfer.setData("application/json", JSON.stringify({ kind: "channel", id: channel.id, categoryId: channel.categoryId ?? null, position: channel.position ?? index }));
        e.dataTransfer.effectAllowed = "move";
      }}
      // B班 2026-11-24: ドラッグ中は行の上/下どちらに入るか挿入ラインで示す
      // （本家と同じ）。従来の ring ハイライトは「どこに入るか」が分からないため廃止。
      onDragOver={(e) => {
        if (!canManage) return;
        e.preventDefault();
        const r = e.currentTarget.getBoundingClientRect();
        setDropPos(e.clientY < r.top + r.height / 2 ? "before" : "after");
      }}
      onDragLeave={() => { setDropPos(null); }}
      onDrop={(e) => {
        if (!canManage) return;
        e.preventDefault();
        e.stopPropagation();
        const pos = dropPos; // setDropPos(null) の前に読む
        setDropPos(null);
        const data = parseDragData(e);
        if (!data || data.kind !== "channel" || data.id === channel.id) return;
        // B班 2026-11-24 後半: 挿入ラインの before/after を位置に反映する。
        // API は「移動対象を除いた一覧の何番目に差し込むか」で受け取るため、
        // 移動元が対象より上にある場合は対象の index を 1 つ引いて換算する。
        // 従来は before/after どちらも同じ position を送っていたため、
        // ラインの示す位置と実際の並びが一致しなかった。
        const draggedIdx = (siblings || []).findIndex((s: any) => s.id === data.id);
        const idxWithout = draggedIdx >= 0 && draggedIdx < index ? index - 1 : index;
        const insertAt = pos === "after" ? idxWithout + 1 : idxWithout;
        onMoveChannel(data.id, channel.categoryId ?? null, insertAt);
      }}
      // D2: 右クリックメニュー（一般ユーザー向け）。サイドバー全体の管理者向け
      // メニューよりこちらを優先するため stopPropagation する。
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
        setShowNotifySub(false);
        setCtxMenu({ x: e.clientX, y: e.clientY });
      }}
    >
      <span className="channel-unread-dot" />
      {dropPos && <span className={`channel-insert-line ${dropPos === "before" ? "is-before" : "is-after"}`} aria-hidden="true" />}
      <Link href={`/servers/${serverId}/channels/${channel.id}`}
        prefetch
        onClick={() => setPending(true)}
        className={`channel-row truncate ${isActive ? "is-active" : ""}`}>
        {voice ? <Volume2 size={18} className="shrink-0 opacity-70" /> : channel.type === "forum" ? <MessagesSquare size={18} className="shrink-0 opacity-70" /> : <Hash size={18} className="shrink-0 opacity-70" />}
        <span className="truncate">{channel.name}</span>
        {channel.isPrivate && <Lock size={12} className="shrink-0 opacity-60" aria-label="非公開チャンネル" />}
        {/* B班 2026-11-24: 未読件数の赤バッジは廃止（本家に無い表現。未読は白ピル＋太字だけ）。
            自分宛メンションの赤バッジ（@n）だけを残す。D2レポート§3の残り項目。 */}
        {mentions > 0 && !isActive && (
          <span className="row-badge animate-scale-in" title={`あなた宛のメンション ${mentions}件`}>
            @{mentions > 99 ? "99+" : mentions}
          </span>
        )}
        {/* B班 2026-11-24: ホバー時のクイック操作（本家と同じ招待＋歯車）。
            招待は全員、歯車は管理権限のある人のみ。row-menu-btn と同じく
            ホバー時のみ表示（タッチ端末では常時表示＝既存の @media ルール）。 */}
        <button onClick={(e) => { e.preventDefault(); e.stopPropagation(); setShowInvite(true); }}
          className="row-menu-btn shrink-0" title="招待を作成" aria-label="招待を作成">
          <UserPlus size={14} />
        </button>
        {canManage && (
          <button onClick={(e) => { e.preventDefault(); e.stopPropagation(); setShowSettingsModal(true); }}
            className="row-menu-btn shrink-0" title="チャンネル設定" aria-label="チャンネル設定">
            <Settings size={14} />
          </button>
        )}
        {canManage && (
          <button ref={menuBtnRef} onClick={(e) => { e.preventDefault(); setMenuOpen((v) => !v); }}
            className="row-menu-btn shrink-0" title="チャンネル設定" aria-label="チャンネル設定">
            <MoreVertical size={14} />
          </button>
        )}
      </Link>
      {voice && voiceParticipants.length > 0 && (
        <div className="mt-0.5 mb-1 space-y-0.5">
          {/* AI-UI修正 第2波 (2026-11-27): アバター 28px→32px、発話中以外も名前を
              少し明るくする。6人目以降は「他N人」にまとめる。 */}
          {(showAllVoiceParticipants ? voiceParticipants : voiceParticipants.slice(0, 5)).map((participant: any) => (
            <div
              key={participant.socketId}
              className={`voice-participant-row ${(participant.speakingLevel || 0) > 0 ? "is-speaking" : ""}`}
              style={participant.speakingLevel ? ({
                // 「喋っている量」だけ強度を上げる。緑は Discord の speaking accent と統一。
                "--speaking-ring": participant.speakingLevel,
              } as React.CSSProperties) : undefined}
            >
              <div
                className={`w-8 h-8 rounded-full accent-bg flex items-center justify-center text-xs font-bold text-white shrink-0 overflow-hidden voice-avatar ${(participant.speakingLevel || 0) > 0 ? "is-speaking" : ""}`}
                style={participant.speakingLevel ? ({
                  "--speaking-level": participant.speakingLevel,
                } as React.CSSProperties) : undefined}
              >
                {participant.avatarUrl && isAllowedPostImageUrl(participant.avatarUrl) ? (
                  <img loading="lazy" src={optimizedAvatarUrl(participant.avatarUrl, 64)} className="w-full h-full object-cover" alt="" />
                ) : (
                  participant.displayName?.[0]?.toUpperCase() || participant.name?.[0]?.toUpperCase() || "?"
                )}
              </div>
              <span
                className="truncate min-w-0 flex-1"
                style={(participant.speakingLevel || 0) > 0 ? undefined : { color: "color-mix(in srgb, var(--text-primary) 80%, var(--text-muted))" }}
              >{participant.displayName || participant.name || "参加者"}</span>
              {participant.screenSharing && <ScreenShare size={11} className="text-emerald-400 shrink-0" />}
              {/* D5: デフン中は赤ヘッドホン（ミュートの赤マイクより優先） */}
              {participant.deafened ? (
                <Headphones size={11} className="text-red-400 shrink-0" />
              ) : (
                participant.audio === false && <MicOff size={11} className="text-red-400 shrink-0" />
              )}
            </div>
          ))}
          {voiceParticipants.length > 5 && (
            <button type="button" onClick={() => setShowAllVoiceParticipants((v) => !v)} className="voice-participant-row w-full text-left" aria-expanded={showAllVoiceParticipants}>
              <span className="truncate">{showAllVoiceParticipants ? "折りたたむ" : `他${voiceParticipants.length - 5}人`}</span>
            </button>
          )}
        </div>
      )}
      {menuOpen && createPortal(
        <>
          <button className="fixed inset-0 z-40 cursor-default" onClick={() => setMenuOpen(false)} aria-label="メニューを閉じる" />
          <div ref={menuRef} className="fixed z-50 w-40 bg-secondary border border-app rounded-lg shadow-xl py-1 text-sm"
            style={menuPos ? { top: menuPos.top, left: menuPos.left } : { top: -9999, left: -9999 }}>
          <button onClick={() => { setMenuOpen(false); setRenameValue(channel.name); setRenaming(true); }} className="w-full text-left px-3 py-1.5 hover:bg-tertiary flex items-center gap-2"><Pencil size={13} /> 名前を変更</button>
          <button onClick={() => { setMenuOpen(false); setShowPermModal(true); }} className="w-full text-left px-3 py-1.5 hover:bg-tertiary flex items-center gap-2"><Lock size={13} /> 非公開設定</button>
          <button onClick={() => { setMenuOpen(false); setShowSettingsModal(true); }} className="w-full text-left px-3 py-1.5 hover:bg-tertiary flex items-center gap-2"><Settings size={13} /> チャンネル設定</button>
          <div className="px-3 py-1 text-xs text-muted">カテゴリへ移動</div>
          {index > 0 && (
            <button onClick={() => { setMenuOpen(false); onMoveChannel(channel.id, channel.categoryId ?? null, Math.max(0, (siblings[index - 1]?.position ?? index - 1))); }} className="w-full text-left px-3 py-1.5 hover:bg-tertiary flex items-center gap-2"><ChevronUp size={13} /> 上へ移動</button>
          )}
          {index < siblings.length - 1 && (
            <button onClick={() => { setMenuOpen(false); onMoveChannel(channel.id, channel.categoryId ?? null, (siblings[index + 1]?.position ?? index + 1)); }} className="w-full text-left px-3 py-1.5 hover:bg-tertiary flex items-center gap-2"><ChevronDown size={13} /> 下へ移動</button>
          )}
          <button onClick={() => moveTo(null)} className="w-full text-left px-3 py-1.5 hover:bg-tertiary">未分類</button>
          {categories.map((cat: any) => (
            <button key={cat.id} onClick={() => moveTo(cat.id)} className="w-full text-left px-3 py-1.5 hover:bg-tertiary truncate">{cat.name}</button>
          ))}
          <button onClick={() => { setMenuOpen(false); setConfirmDelete(true); }} className="w-full text-left px-3 py-1.5 hover:bg-tertiary text-red-400 flex items-center gap-2"><Trash2 size={13} /> 削除</button>
          </div>
        </>,
        document.body,
      )}
      {/* D2: チャンネル行の右クリックメニュー（一般ユーザー向け）。 */}
      {ctxMenu && createPortal(
        <>
          <button className="fixed inset-0 z-40 cursor-default" onClick={() => { setCtxMenu(null); setShowNotifySub(false); }} aria-label="メニューを閉じる" />
          <div
            className="fixed z-50 w-56 bg-secondary border border-app rounded-lg shadow-xl py-1 text-sm"
            style={{
              top: Math.max(8, Math.min(ctxMenu.y, window.innerHeight - 268 - 8)),
              left: Math.max(8, Math.min(ctxMenu.x, window.innerWidth - 224 - 8)),
            }}
            onClick={(e) => e.stopPropagation()}
            role="menu"
          >
            <button onClick={() => { setCtxMenu(null); onMarkChannelRead?.(channel.id); }} className="w-full text-left px-3 py-1.5 hover:bg-tertiary flex items-center gap-2"><CheckCheck size={14} /> 既読にする</button>
            <button onClick={() => { setCtxMenu(null); onSetChannelNotify?.(channel.id, notifyLevel === "none" ? "all" : "none"); }} className="w-full text-left px-3 py-1.5 hover:bg-tertiary flex items-center gap-2">{notifyLevel === "none" ? <Bell size={14} /> : <BellOff size={14} />} {notifyLevel === "none" ? "ミュートを解除" : "ミュートする"}</button>
            <button onClick={() => setShowNotifySub((v) => !v)} className="w-full text-left px-3 py-1.5 hover:bg-tertiary flex items-center gap-2 justify-between"><span className="flex items-center gap-2"><Bell size={14} /> 通知設定</span><ChevronDown size={13} className={showNotifySub ? "rotate-180" : ""} /></button>
            {showNotifySub && (
              <div className="py-1 bg-tertiary/40">
                {NOTIFY_OPTIONS.map((opt) => (
                  <button key={opt.value} onClick={() => { setCtxMenu(null); setShowNotifySub(false); onSetChannelNotify?.(channel.id, opt.value); }} className={`w-full text-left pl-9 pr-3 py-1.5 hover:bg-tertiary flex items-center justify-between ${notifyLevel === opt.value ? "text-primary font-medium" : "text-muted"}`}>
                    {opt.label}
                    {notifyLevel === opt.value && <Check size={14} />}
                  </button>
                ))}
              </div>
            )}
            <div className="border-t border-app my-1" />
            <button onClick={() => { setCtxMenu(null); copyText(`${window.location.origin}/servers/${serverId}/channels/${channel.id}`, "チャンネルのリンクをコピーしました。"); }} className="w-full text-left px-3 py-1.5 hover:bg-tertiary flex items-center gap-2"><Link2 size={14} /> リンクをコピー</button>
            <button onClick={() => { setCtxMenu(null); copyText(channel.id, "チャンネルIDをコピーしました。"); }} className="w-full text-left px-3 py-1.5 hover:bg-tertiary flex items-center gap-2"><Copy size={14} /> チャンネルIDをコピー</button>
          </div>
        </>,
        document.body,
      )}
      {confirmDelete && (
        <ConfirmModal
          title="チャンネルを削除"
          message={`#${channel.name} を削除しますか? 中のメッセージもすべて削除されます。`}
          onConfirm={remove}
          onCancel={() => setConfirmDelete(false)}
        />
      )}
      {showInvite && (
        <ServerInviteModal serverId={serverId} onClose={() => setShowInvite(false)} />
      )}
      {showPermModal && (
        <ChannelPrivacyModal
          channel={channel} serverId={serverId} serverRoles={serverRoles} serverMembers={serverMembers}
          onClose={() => setShowPermModal(false)}
          onSaved={() => { setShowPermModal(false); onMutate(); }}
        />
      )}
      {showSettingsModal && (
        <ChannelSettingsModal
          channel={channel} serverId={serverId}
          onClose={() => setShowSettingsModal(false)}
          onSaved={() => { setShowSettingsModal(false); onMutate(); }}
        />
      )}
    </div>
  );
}

// チャンネルの非公開設定モーダル。誰でも見えるON/OFFの切り替えと、
// OFF(非公開)時に閲覧を許可するロール・メンバーを個別に選べる。
function ChannelPrivacyModal({ channel, serverId, serverRoles, serverMembers, onClose, onSaved }: any) {
  const [isPrivate, setIsPrivate] = useState<boolean>(!!channel.isPrivate);
  // 2026-12-15 日次 #1: 上書きだけの行 (canView=false) は閲覧許可ではない。
  // 全行を初期チェックにすると、開いて保存するだけで閲覧権が付いてしまう。
  const [roleIds, setRoleIds] = useState<Set<string>>(new Set((channel.allowedRoles || []).filter((a: any) => a.canView !== false).map((a: any) => a.roleId)));
  const [memberIds, setMemberIds] = useState<Set<string>>(new Set((channel.allowedMembers || []).filter((a: any) => a.canView !== false).map((a: any) => a.serverMemberId)));
  const [saving, setSaving] = useState(false);
  // B-52: チャンネルごとの権限上書き（ロール単位。送信・管理のみ）。
  // 値："" = 未設定（サーバー権限に従う）/ "allow" = 許可 / "deny" = 拒否。
  const [roleOverrides, setRoleOverrides] = useState<Record<string, { allow: string[]; deny: string[] }>>(() => {
    const init: Record<string, { allow: string[]; deny: string[] }> = {};
    for (const a of channel.allowedRoles || []) {
      if ((a.allow || []).length > 0 || (a.deny || []).length > 0) {
        init[a.roleId] = { allow: a.allow || [], deny: a.deny || [] };
      }
    }
    return init;
  });
  const overrideValue = (roleId: string, perm: string) => {
    const ov = roleOverrides[roleId];
    if (!ov) return "";
    if (ov.allow.includes(perm)) return "allow";
    if (ov.deny.includes(perm)) return "deny";
    return "";
  };
  const setOverrideValue = (roleId: string, perm: string, value: string) => {
    setRoleOverrides((prev) => {
      const next = { ...prev };
      const cur = next[roleId] || { allow: [], deny: [] };
      const allow = cur.allow.filter((p) => p !== perm);
      const deny = cur.deny.filter((p) => p !== perm);
      if (value === "allow") allow.push(perm);
      if (value === "deny") deny.push(perm);
      if (allow.length === 0 && deny.length === 0) delete next[roleId];
      else next[roleId] = { allow, deny };
      return next;
    });
  };

  const toggleSet = (set: Set<string>, id: string, setter: (s: Set<string>) => void) => {
    const next = new Set(set);
    if (next.has(id)) next.delete(id); else next.add(id);
    setter(next);
  };

  const save = async () => {
    setSaving(true);
    const res = await fetch(`/api/servers/${serverId}/channels/${channel.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        isPrivate,
        allowedRoleIds: Array.from(roleIds),
        allowedMemberIds: Array.from(memberIds),
        roleOverrides: Object.entries(roleOverrides).map(([roleId, ov]) => ({ roleId, allow: ov.allow, deny: ov.deny })),
      }),
    });
    setSaving(false);
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: (data as any)?.error || "非公開設定の保存に失敗しました。", kind: "discord" } }));
      return;
    }
    onSaved();
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4" onClick={onClose}>
      <div className="bg-secondary rounded-lg w-full max-w-sm p-4 space-y-3 max-h-[80vh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
        <div className="font-bold flex items-center gap-2"><Lock size={16} /> #{channel.name} の非公開設定</div>
        <label className="flex items-center gap-2 text-sm cursor-pointer">
          <input type="checkbox" checked={isPrivate} onChange={(e) => setIsPrivate(e.target.checked)} />
          このチャンネルを非公開にする(許可したロール・メンバーだけが閲覧可能)
        </label>
        {isPrivate && (
          <>
            <div>
              <div className="text-xs text-muted mb-1">閲覧を許可するロール</div>
              <div className="space-y-1 max-h-32 overflow-y-auto">
                {(serverRoles || []).length === 0 && <div className="text-xs text-muted">ロールがありません</div>}
                {(serverRoles || []).map((r: any) => (
                  <label key={r.id} className="flex items-center gap-2 text-sm cursor-pointer">
                    <input type="checkbox" checked={roleIds.has(r.id)} onChange={() => toggleSet(roleIds, r.id, setRoleIds)} />
                    <span style={r.color ? { color: r.color } : undefined}>{r.name}</span>
                  </label>
                ))}
              </div>
            </div>
            <div>
              <div className="text-xs text-muted mb-1">閲覧を許可する個別メンバー</div>
              <div className="space-y-1 max-h-32 overflow-y-auto">
                {(serverMembers || []).map((m: any) => (
                  <label key={m.id} className="flex items-center gap-2 text-sm cursor-pointer">
                    <input type="checkbox" checked={memberIds.has(m.id)} onChange={() => toggleSet(memberIds, m.id, setMemberIds)} />
                    <span className="truncate">{m.nickname || m.user?.displayName || m.user?.username}</span>
                  </label>
                ))}
              </div>
            </div>
          </>
        )}
        <div>
          <div className="text-xs text-muted mb-1">権限の上書き（ロール単位・非公開でなくても使える）</div>
          <div className="text-[11px] text-muted mb-2">「拒否」は「許可」より優先されます。未設定の場合はサーバーの権限に従います。お知らせチャンネルのように、送信を特定のロールだけに絞りたいときに使います。</div>
          <div className="space-y-1 max-h-48 overflow-y-auto">
            {(serverRoles || []).length === 0 && <div className="text-xs text-muted">ロールがありません</div>}
            {(serverRoles || []).map((r: any) => (
              <div key={r.id} className="flex items-center gap-2 text-sm">
                <span className="truncate flex-1" style={r.color ? { color: r.color } : undefined}>{r.name}</span>
                <select
                  className="input !py-1 !px-2 text-xs w-24"
                  value={overrideValue(r.id, "SEND_MESSAGES")}
                  onChange={(e) => setOverrideValue(r.id, "SEND_MESSAGES", e.target.value)}
                  aria-label={`${r.name} の送信権限`}
                >
                  <option value="">送信：未設定</option>
                  <option value="allow">送信：許可</option>
                  <option value="deny">送信：拒否</option>
                </select>
                <select
                  className="input !py-1 !px-2 text-xs w-24"
                  value={overrideValue(r.id, "MANAGE_MESSAGES")}
                  onChange={(e) => setOverrideValue(r.id, "MANAGE_MESSAGES", e.target.value)}
                  aria-label={`${r.name} の管理権限`}
                >
                  <option value="">管理：未設定</option>
                  <option value="allow">管理：許可</option>
                  <option value="deny">管理：拒否</option>
                </select>
              </div>
            ))}
          </div>
        </div>
        <div className="flex justify-end gap-2 pt-2">
          <button onClick={onClose} className="px-3 py-1.5 text-sm rounded hover:bg-tertiary">キャンセル</button>
          <button onClick={save} disabled={saving} className="px-3 py-1.5 text-sm rounded accent-bg text-white disabled:opacity-50">保存</button>
        </div>
      </div>
    </div>
  );
}

// チャンネルのトピック / スローモード / NSFW / お知らせ設定モーダル。
function ChannelSettingsModal({ channel, serverId, onClose, onSaved }: any) {
  const [topic, setTopic] = useState(channel.topic || "");
  const [slowmodeSeconds, setSlowmodeSeconds] = useState<number>(channel.slowmodeSeconds || 0);
  const [isNsfw, setIsNsfw] = useState<boolean>(!!channel.isNsfw);
  const [isAnnouncement, setIsAnnouncement] = useState<boolean>(!!channel.isAnnouncement);
  // 0541 #18: 既存の50/99人設定も実効上限25人として表示する。
  const [userLimit, setUserLimit] = useState<number>(Math.min(25, channel.userLimit || 0));
  const [saving, setSaving] = useState(false);

  const save = async () => {
    setSaving(true);
    const res = await fetch(`/api/servers/${serverId}/channels/${channel.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ topic, slowmodeSeconds, isNsfw, isAnnouncement: channel.type === "text" ? isAnnouncement : false, userLimit: channel.type === "voice" || channel.type === "stage" ? userLimit : 0 }),
    });
    setSaving(false);
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: (data as any)?.error || "チャンネル設定の保存に失敗しました。", kind: "discord" } }));
      return;
    }
    onSaved();
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4" onClick={onClose}>
      <div className="bg-secondary rounded-lg w-full max-w-sm p-4 space-y-3 max-h-[80vh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
        <div className="font-bold">#{channel.name} の設定</div>
        <div>
          <label className="text-sm text-muted">トピック</label>
          <input className="input mt-1" value={topic} onChange={(e) => setTopic(e.target.value)} maxLength={120} placeholder="このチャンネルについて" />
        </div>
        <div>
          <label className="text-sm text-muted">スローモード</label>
          <select className="input mt-1" value={slowmodeSeconds} onChange={(e) => setSlowmodeSeconds(Number(e.target.value))}>
            {[[0, "なし"], [5, "5秒"], [10, "10秒"], [30, "30秒"], [60, "1分"], [300, "5分"]].map(([v, label]) => (
              <option key={v} value={v}>{label}</option>
            ))}
          </select>
          <div className="text-xs text-muted mt-1">送信間隔を制限します（サーバー管理者は対象外）。</div>
        </div>
        {(channel.type === "voice" || channel.type === "stage") && (
          <div>
            <label className="text-sm text-muted">人数制限</label>
            <select className="input mt-1" value={userLimit} onChange={(e) => setUserLimit(Number(e.target.value))}>
              {[[0, "最大25人"], [2, "2人"], [5, "5人"], [10, "10人"], [25, "25人"]].map(([v, label]) => (
                <option key={v} value={v}>{label}</option>
              ))}
            </select>
            <div className="text-xs text-muted mt-1">ボイスチャンネルに参加できる人数の上限です。</div>
          </div>
        )}
        <label className="flex items-center gap-2 text-sm cursor-pointer">
          <input type="checkbox" checked={isNsfw} onChange={(e) => setIsNsfw(e.target.checked)} />
          NSFWチャンネル
        </label>
        {channel.type === "text" && (
          <label className="flex items-center gap-2 text-sm cursor-pointer">
            <input type="checkbox" checked={isAnnouncement} onChange={(e) => setIsAnnouncement(e.target.checked)} />
            お知らせチャンネル
          </label>
        )}
        <div className="flex justify-end gap-2 pt-2">
          <button onClick={onClose} className="px-3 py-1.5 text-sm rounded hover:bg-tertiary">キャンセル</button>
          <button onClick={save} disabled={saving} className="px-3 py-1.5 text-sm rounded accent-bg text-white disabled:opacity-50">保存</button>
        </div>
      </div>
    </div>
  );
}

// ロールなし（特別表示なし）の判定を親と MemberSection で共有する。
// @everyone（position 0・hoist なし）は全員が持つため topRoleOf が返すが、
// グループキーは "none" になる。
function topRoleOfMember(m: any) {
  const roles = (m.roles || []) as any[];
  if (roles.length === 0) return null;
  return roles.reduce((top: any, r: any) => (r.position > top.position ? r : top), roles[0]);
}
function memberGroupKey(m: any, ownerId: string | null | undefined) {
  if (m.userId === ownerId) return "owner";
  const top = topRoleOfMember(m);
  return top?.hoist ? `role:${top.id}` : "none";
}
function MemberSection({
  title, members, memberPresence, memberActivities, canKick, canBan, canTimeout, canManageRoles, myTopRolePosition, serverRoles, friendIds,
  kickMember, banMember, timeoutMember, clearTimeout, assignRole, unassignRole, ownerId, meId, dimOffline = false, hideNoneGroup = false,
}: any) {
  // P2-4: ロール別グループ表示。オーナー → position の高いロール順 → ロール無し
  // (「メンバー」) の順に小見出しを出す。グループ内は渡された順序のまま。
  const topRoleOf = topRoleOfMember;
  const groups: { key: string; label: string; sortKey: number; color: string | null; members: any[] }[] = [];
  const groupByKey = new Map<string, (typeof groups)[number]>();
  for (const m of members) {
    const isOwner = m.userId === ownerId;
    const top = isOwner ? null : topRoleOf(m);
    // B-50: 別枠表示（hoist）がオンのロールだけが自分のグループを持つ。
    // オフのロールのメンバーは「メンバー」枠にまとめる（Discord と同じ）。
    const key = memberGroupKey(m, ownerId);
    let g = groupByKey.get(key);
    if (!g) {
      g = {
        key,
        label: isOwner ? "オーナー" : top?.hoist ? top.name : "メンバー",
        sortKey: isOwner ? Number.POSITIVE_INFINITY : top ? top.position : -1,
        color: isOwner ? null : top?.color ?? null,
        members: [],
      };
      groupByKey.set(key, g);
      groups.push(g);
    }
    g.members.push(m);
  }
  groups.sort((a, b) => b.sortKey - a.sortKey || a.label.localeCompare(b.label, "ja"));
  // D2: グループ内は参加順ではなく名前順 (Discord と同じ)。
  for (const g of groups) {
    g.members.sort((a, b) =>
      (a.user?.displayName || a.user?.username || "").localeCompare(b.user?.displayName || b.user?.username || "", "ja")
    );
  }
  const renderMember = (m: any) => (
    <MemberRow key={m.id} member={m} presence={memberPresence[m.userId]} activity={memberActivities?.[m.userId]?.[0]} activities={memberActivities?.[m.userId] || []} dimOffline={dimOffline}
      canKick={canKick} canBan={canBan} canTimeout={canTimeout} canManageRoles={canManageRoles}
      myTopRolePosition={myTopRolePosition} serverRoles={serverRoles} isFriend={friendIds?.has(m.userId)}
      kickMember={kickMember} banMember={banMember} timeoutMember={timeoutMember} clearTimeout={clearTimeout}
      assignRole={assignRole} unassignRole={unassignRole}
      ownerId={ownerId} meId={meId} />
  );
  return (
    <div>
      <div className="member-section-title">{title}</div>
      <div className="space-y-0.5">
        {members.length === 0 && <div className="text-xs text-muted px-2 py-1">該当ユーザーはいません</div>}
        {groups.filter((g) => !(hideNoneGroup && g.key === "none")).map((g) => (
          <div key={g.key}>
            <div className="member-section-title !py-1" style={g.color ? { color: g.color } : undefined}>
              {g.label} — {g.members.length}
            </div>
            {g.members.map(renderMember)}
          </div>
        ))}
      </div>
    </div>
  );
}

// Discord風のメンバープロフィールポップオーバー。document.body に portal 表示するため、
// メンバー一覧の overflow-y-auto な枠にクリップされたり、オフラインメンバーの
// dim(opacity-60)を引き継いで薄く見えたりすることがない。
function MemberRow({
  member: m, presence, activity, activities, dimOffline, canKick, canBan, canTimeout, canManageRoles, myTopRolePosition, serverRoles, isFriend,
  kickMember, banMember, timeoutMember, clearTimeout, assignRole, unassignRole, ownerId, meId,
}: any) {
  const [open, setOpen] = useState(false);
  const online = !!presence?.online;
  const statusClass = online ? presence?.status || "online" : "";
  const anchorRef = useRef<HTMLButtonElement>(null);
  const colorRole = topColorRole(m.roles);
  const iconRole = topIconRole(m.roles);
  const isSelf = m.userId === meId;
  const isTargetOwner = m.userId === ownerId;
  const timedOutUntil = m.timeoutUntil ? new Date(m.timeoutUntil) : null;
  const isTimedOut = !!(timedOutUntil && timedOutUntil.getTime() > Date.now());
  const canModerateTarget = !isSelf && !isTargetOwner;
  // AI-UI修正 第2波 (2026-11-27): オフラインの薄さは globals.css の
  // .member-row.is-offline (opacity .45) ではなく、コンポーネント側で
  // 上書きする (opacity .85 + 名前を muted 色 + アバターを grayscale)。
  const isDimmed = dimOffline && !online;
  // 2行目はアクティビティかカスタムステータスだけ。ロール名はフォールバック
  // から外す。どちらも無ければ2行目を出さない。
  const memberSub = activity ? activityText(activity) : m.user.customStatus;

  return (
    <div className="relative">
      <button
        ref={anchorRef}
        onClick={() => setOpen((v) => !v)}
        className={`member-row [content-visibility:auto] [contain-intrinsic-size:auto_44px] ${open ? "is-open" : ""} ${isDimmed ? "is-offline" : ""}`}
        style={isDimmed ? { opacity: 0.85 } : undefined}
      >
        <div className="relative shrink-0">
          <Avatar src={m.user.avatarUrl} name={m.user.displayName} size={32} decoration={m.user.avatarDecoration} className={isDimmed ? "grayscale" : ""} />
          <span className={`presence-dot ${statusClass}`} />
        </div>
        <div className="truncate min-w-0 flex-1">
          <div className={`member-name truncate flex items-center gap-1 ${!isDimmed && isGradientRole(colorRole) ? "role-gradient-text" : ""}`} style={isDimmed ? { color: "var(--text-muted)" } : getRoleTextStyle(colorRole)}>
            {m.user.displayName}
            {/* D2: メンバー一覧にも BOT タグを出す（メッセージ側の著者名と同じ表示）。 */}
            {m.user?.isBot && <span className="text-[11px] font-bold bg-[#5865f2] text-white rounded px-1 py-px leading-none">BOT</span>}
            <RoleIcon role={iconRole} size={14} />
            {isTimedOut && <Clock size={11} className="text-amber-400 shrink-0" />}
          </div>
          {/* Discord風アクティビティ表示: アクティビティかカスタムステータスだけを出す
              (Discord と同じ)。どちらも無ければ2行目は出さない。
              カスタムステータスはプロフィールカード側で引き続き見られる。 */}
          {memberSub && <div className="member-sub truncate">{memberSub}</div>}
        </div>
      </button>

      <FloatingPanel open={open} onClose={() => setOpen(false)} anchorRef={anchorRef} align="end" width={272}>
        <ServerProfileCard
          targetUser={m.user}
          presence={presence}
          activities={activities}
          joinedAt={m.joinedAt}
          colorRole={colorRole}
          iconRole={iconRole}
          isTargetOwner={isTargetOwner}
          isSelf={isSelf}
          isTimedOut={isTimedOut}
          timedOutUntil={timedOutUntil}
          roles={m.roles}
          serverRoles={serverRoles}
          canManageRoles={canManageRoles}
          myTopRolePosition={myTopRolePosition}
          canModerateTarget={canModerateTarget}
          canKick={canKick}
          canBan={canBan}
          canTimeout={canTimeout}
          isFriend={isFriend}
          onKick={() => { kickMember(m.id); setOpen(false); }}
          onBan={() => { banMember(m.id); setOpen(false); }}
          onSetTimeout={(minutes: number) => { timeoutMember(m.id, minutes); setOpen(false); }}
          onClearTimeout={() => { clearTimeout(m.id); setOpen(false); }}
          onAssignRole={(roleId: string) => assignRole(m.id, roleId)}
          onUnassignRole={(roleId: string) => unassignRole(m.id, roleId)}
          onClose={() => setOpen(false)}
        />
      </FloatingPanel>
    </div>
  );
}

// メンバー一覧・チャットのメンバー名クリックの両方から使う、サーバー用プロフィールカードの中身。
// ロールバッジ表示・(権限があれば)ロールの付け外し・フレンドならDMボタン・モデレーション操作をまとめる。
function ServerProfileCard({
  targetUser, presence, activities, joinedAt, colorRole, iconRole, isTargetOwner, isSelf, isTimedOut, timedOutUntil, roles, serverRoles,
  canManageRoles, myTopRolePosition, canModerateTarget, canKick, canBan, canTimeout, isFriend,
  onKick, onBan, onSetTimeout, onClearTimeout, onAssignRole, onUnassignRole, onClose,
}: any) {
  const [timeoutMenuOpen, setTimeoutMenuOpen] = useState(false);
  const [roleMenuOpen, setRoleMenuOpen] = useState(false);
  const { data: mutualData } = useSWR(targetUser?.username ? `/api/users/${targetUser.username}/mutual-servers` : null, fetcher);
  const mutualServers: any[] = mutualData?.servers || [];
  const memberRoleIds = new Set((roles || []).map((r: any) => r.id));
  const assignableRoles = (serverRoles || []).filter((r: any) => myTopRolePosition === Infinity || r.position < myTopRolePosition);
  const showRoleManager = canManageRoles && !isTargetOwner && assignableRoles.length > 0;

  const isOnline = !!presence?.online;
  const statusValue = isOnline ? presence?.status || "online" : "offline";
  const statusLabel = { online: "オンライン", idle: "退席中", dnd: "取り込み中", offline: "オフライン" }[statusValue as "online" | "idle" | "dnd" | "offline"];
  const joinedLabel = joinedAt ? new Date(joinedAt).toLocaleDateString("ja-JP") : null;

  return (
    <div className="bg-secondary border border-app rounded-lg shadow-xl overflow-hidden text-left max-h-[80vh] overflow-y-auto">
      <div
        className="h-16 w-full relative"
        style={
          targetUser.bannerUrl && isAllowedPostImageUrl(targetUser.bannerUrl)
            ? { backgroundImage: cssBackgroundUrl(targetUser.bannerUrl), backgroundSize: "cover", backgroundPosition: "center" }
            // accentColor は #RRGGBB のみ使用し、それ以外 (既存の不正値) は既定色に
            // フォールバックする。未検証の値を linear-gradient() に補間すると
            // url() 経由の CSS インジェクション (他サーバーへの GET) になる。
            : { background: `linear-gradient(135deg, ${isValidAccentColor(targetUser.accentColor) ? targetUser.accentColor : "var(--accent)"}, rgba(0,0,0,.35))` }
        }
      >
        <div className="absolute top-2 right-2">
          <ProfileBadgeShelf user={targetUser} size={22} />
        </div>
      </div>
      <div className="p-3 pt-0 border-b border-app bg-tertiary/40">
        <div className="flex items-end gap-2.5 -mt-6">
          <div className="relative shrink-0">
            <Avatar src={targetUser.avatarUrl} name={targetUser.displayName} size={56} className="profile-card-avatar-ring" decoration={targetUser.avatarDecoration} />
            <span className={`presence-dot ${statusValue === "offline" ? "" : statusValue}`} style={{ right: 2, bottom: 2, width: 14, height: 14, borderWidth: 3 }} />
          </div>
        </div>
        <div className="min-w-0 mt-1.5">
          <div className={`font-bold truncate flex items-center gap-1 ${isGradientRole(colorRole) ? "role-gradient-text" : ""}`} style={getRoleTextStyle(colorRole)}>
            {targetUser.displayName}
            <RoleIcon role={iconRole} size={15} />
          </div>
          <div className="text-xs text-muted truncate">@{targetUser.username} ・ {statusLabel}</div>
          {targetUser.customStatus && <div className="custom-status-text truncate mt-1">{targetUser.customStatus}</div>}
          {/* Discord風アクティビティ表示: 今していることを全件出す (最大3件)。 */}
          {activities?.length > 0 && (
            <div className="mt-1.5 space-y-0.5">
              {activities.map((a: any, i: number) => (
                <div key={i} className="text-xs truncate" title={activityText(a)}>{activityText(a)}</div>
              ))}
            </div>
          )}
        </div>
        {isTargetOwner && <div className="text-[11px] text-amber-400 mt-2">サーバー作成者</div>}
        {joinedLabel && <div className="text-[11px] text-muted mt-1">サーバー参加日: {joinedLabel}</div>}
        {targetUser.createdAt && <div className="text-[11px] text-muted mt-1">アカウント登録日: {new Date(targetUser.createdAt).toLocaleDateString("ja-JP")}</div>}
        {targetUser.bio && <div className="text-xs text-muted mt-2 whitespace-pre-wrap break-words line-clamp-3">{targetUser.bio}</div>}
        {isTimedOut && timedOutUntil && (
          <div className="text-[11px] text-amber-400 mt-2 flex items-center gap-1">
            <Clock size={11} /> {timedOutUntil.toLocaleString("ja-JP")} までタイムアウト中
          </div>
        )}
      </div>

      {roles?.length > 0 && (
        <div className="p-3 border-b border-app">
          <div className="text-[11px] text-muted uppercase mb-1.5">ロール</div>
          <div className="flex flex-wrap gap-1">
            {roles.map((r: any) => (
              <span key={r.id} className={`text-xs px-2 py-0.5 rounded-full border border-app flex items-center gap-1 ${isGradientRole(r) ? "role-gradient-pill role-gradient-text" : ""}`}
                style={getRoleBadgeStyle(r)}>
                <RoleIcon role={r} size={12} />
                {r.name}
              </span>
            ))}
          </div>
        </div>
      )}

      {mutualServers.length > 0 && (
        <div className="p-3 border-b border-app">
          <div className="text-[11px] text-muted uppercase mb-1.5">共通サーバー ({mutualServers.length})</div>
          <div className="flex flex-wrap gap-1.5">
            {mutualServers.slice(0, 3).map((sv: any) => (
              <span key={sv.id} className="flex items-center gap-1.5 text-xs bg-tertiary rounded-full pl-0.5 pr-2 py-0.5" title={sv.name}>
                {/* B1以前の任意ホストアイコンは描画せずイニシャルに落とす。 */}
                {sv.iconUrl && isAllowedPostImageUrl(sv.iconUrl) ? <img loading="lazy" src={optimizedImageUrl(sv.iconUrl, 64)} alt="" className="w-5 h-5 rounded-full object-cover" /> : <span className="w-5 h-5 rounded-full bg-secondary flex items-center justify-center text-[11px] font-bold">{sv.name?.slice(0, 1)}</span>}
                <span className="max-w-[100px] truncate">{sv.name}</span>
              </span>
            ))}
            {mutualServers.length > 3 && <span className="text-xs text-muted self-center">他 {mutualServers.length - 3}件</span>}
          </div>
        </div>
      )}

      {showRoleManager && (
        <div className="border-b border-app">
          <button onClick={() => setRoleMenuOpen((v) => !v)}
            className="w-full flex items-center justify-between gap-2 px-3 py-2 text-sm hover:bg-tertiary">
            <span className="flex items-center gap-2 text-muted"><ShieldCheck size={14} /> ロールを管理</span>
            <ChevronDown size={14} className={`text-muted transition-transform ${roleMenuOpen ? "rotate-180" : ""}`} />
          </button>
          {roleMenuOpen && (
            <div className="px-3 pb-2.5 space-y-0.5 max-h-40 overflow-y-auto">
              {assignableRoles.map((r: any) => {
                const has = memberRoleIds.has(r.id);
                return (
                  <label key={r.id} className="flex items-center gap-2 px-1.5 py-1 rounded hover:bg-tertiary text-sm cursor-pointer">
                    <input
                      type="checkbox"
                      checked={has}
                      onChange={() => (has ? onUnassignRole(r.id) : onAssignRole(r.id))}
                      className="checkbox-custom"
                    />
                    <span className={`truncate ${isGradientRole(r) ? "role-gradient-text" : ""}`} style={getRoleTextStyle(r)}>{r.name}</span>
                  </label>
                );
              })}
            </div>
          )}
        </div>
      )}

      <div className="p-1.5 text-sm">
        <Link href={`/profile/${targetUser.username}`} onClick={onClose}
          className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded hover:bg-tertiary">
          <ExternalLink size={14} /> Xのプロフィールを見る
        </Link>

        {isFriend && !isSelf && (
          <Link href={`/dm/${targetUser.id}`} onClick={onClose}
            className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded hover:bg-tertiary text-accent">
            <MessageCircle size={14} /> DMを送る
          </Link>
        )}

        {canModerateTarget && (canKick || canBan || canTimeout) && <div className="border-t border-app my-1" />}

        {canModerateTarget && canTimeout && !isTimedOut && (
          <div className="relative">
            <button onClick={() => setTimeoutMenuOpen((v) => !v)}
              className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded hover:bg-tertiary text-amber-400">
              <Clock size={14} /> タイムアウト
            </button>
            {timeoutMenuOpen && (
              <div className="pl-6 pb-1 flex flex-col">
                {[["10分", 10], ["1時間", 60], ["1日", 60 * 24], ["1週間", 60 * 24 * 7]].map(([label, minutes]) => (
                  <button key={label as string}
                    onClick={() => { onSetTimeout(minutes as number); setTimeoutMenuOpen(false); }}
                    className="text-left px-2.5 py-1 rounded hover:bg-tertiary text-xs text-muted hover:text-primary">
                    {label}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
        {canModerateTarget && canTimeout && isTimedOut && (
          <button onClick={onClearTimeout}
            className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded hover:bg-tertiary text-amber-400">
            <Clock size={14} /> タイムアウトを解除
          </button>
        )}

        {canModerateTarget && canKick && (
          <button onClick={onKick}
            className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded hover:bg-tertiary text-red-400">
            <UserMinus size={14} /> キック
          </button>
        )}

        {canModerateTarget && canBan && (
          <button onClick={onBan}
            className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded hover:bg-tertiary text-red-400">
            <Ban size={14} /> BAN
          </button>
        )}
      </div>
    </div>
  );
}

// N-09 (C班 2026-11-24): 本家と同じく 3 人までは名前を列挙し、4 人以上は
// 「複数人が入力中...」にする。名前は太字（.typing-strip-name）で出す。
// ピル背景は D4 時点で既に transparent（背景なし）のため除去の必要なし。
function formatTypingLabel(names: string[]): React.ReactNode {
  const safe = names.filter(Boolean);
  if (safe.length === 0) return "";
  if (safe.length >= 4) return <>複数人が入力中...</>;
  return (
    <>
      {safe.slice(0, 3).map((n, i) => (
        <span key={`${n}-${i}`}>
          {i > 0 && "、"}
          <strong className="typing-strip-name">{n}</strong>
        </span>
      ))}
      が入力中...
    </>
  );
}

// 2026-11-23 RT-P1-10: リアクションの差分更新。ペイロードは pushChannelReaction と
// 同じ { messageId, emoji, reacted, userId }。該当メッセージの reactions だけを
// 書き換える (全件再取得しない)。楽観更新とソケット受信の二重適用でも同じ結果になる (冪等)。
function applyChannelReaction(list: any[], data: any): any[] {
  if (!Array.isArray(list) || !data?.messageId || !data?.emoji || !data?.userId) return list;
  return list.map((m) => {
    if (m.id !== data.messageId) return m;
    const reactions = Array.isArray(m.reactions) ? [...m.reactions] : [];
    const idx = reactions.findIndex((r: any) => r.userId === data.userId && r.emoji === data.emoji);
    if (data.reacted) {
      if (idx === -1) reactions.push({ userId: data.userId, emoji: data.emoji });
    } else if (idx !== -1) {
      reactions.splice(idx, 1);
    }
    return { ...m, reactions };
  });
}

function TextChannelPanel({
  initialReadAt = null, channelId, channelName, channel, channelNotifyLevel, onChannelNotify, showMembers, setShowMembers, setShowChannels, serverId, members, membersTotal, channels, canManageMessages, canSendMessages, announcementReadOnly, canBypassSlowmode, canSpecialMention, canManageChannels, onSeen, mutateReadStates, mutateServer, memberPresence, memberActivities, blockedUserIds,
  serverRoles, ownerId, friendIds, canKick, canBan, canTimeout, canManageRoles, myTopRolePosition,
  kickMember, banMember, timeoutMember, clearTimeout: clearTimeoutProp, assignRole, unassignRole,
  onOpenGame,
}: any) {
  const { data: session } = useSession();
  const router = useRouter();
  const meId = (session?.user as any)?.id;
  // B-49: スレッド一覧・作成。親チャンネルでのみ一覧を取る（スレッドの中では取らない）。
  const [showThreads, setShowThreads] = useState(false);
  const { data: channelThreads, mutate: mutateThreads } = useSWR(
    channel?.threadOfId ? null : `/api/servers/${serverId}/channels/${channelId}/threads`,
    fetcher
  );
  const threadByRootId = useMemo(() => {
    const map = new Map<string, any>();
    // 2026-12-08 日次 #16: API は { threads, hasMore } を返す（旧形の配列にも対応）。
    // fetcher は r.ok を見ないため {error} が返ることもある。非配列は空扱いにする
    // （for-of に非イテラブルを渡すとページ全体が落ちる）。
    const list = Array.isArray(channelThreads) ? channelThreads : (channelThreads?.threads ?? []);
    for (const t of list) if (t.rootMessage?.id) map.set(t.rootMessage.id, t);
    return map;
  }, [channelThreads]);
  const createThreadRef = useRef(false);
  const createThread = async (message: any) => {
    if (createThreadRef.current) return;
    createThreadRef.current = true;
    try {
      const res = await fetch(`/api/servers/${serverId}/channels/${channelId}/threads`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messageId: message.id }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: data.error || "スレッドを作成できませんでした", kind: "discord" } }));
        return;
      }
      void mutateThreads();
      router.push(`/servers/${serverId}/channels/${data.id}`);
    } finally {
      createThreadRef.current = false;
    }
  };
  // 2026-11-24 日次 #12: 失敗時はトーストを出し、成功時のみ再読込する。
  // 従来は例外も res.ok も見ず無条件で mutateServer() していた。
  const unarchivingRef = useRef(false);
  const unarchiveThread = async () => {
    if (unarchivingRef.current) return;
    unarchivingRef.current = true;
    try {
      const res = await fetch(`/api/servers/${serverId}/channels/${channel.threadOfId}/threads/${channelId}/archive`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ archived: false }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: (data as any)?.error || "アーカイブの解除に失敗しました。", kind: "discord" } }));
        return;
      }
      void mutateServer();
    } catch {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "アーカイブの解除に失敗しました。", kind: "discord" } }));
    } finally {
      unarchivingRef.current = false;
    }
  };
  // D4: messages が未取得の間はスケルトンを出す。通信失敗時は
  // SWR の error を見てスケルトンを出しっぱなしにしない。
  const { data: messages, error: messagesLoadError, isValidating: messagesValidating, mutate } = useSWR(`/api/channels/${channelId}/messages`, fetcher, {
    // Socket.IOを即時更新の主経路にし、HTTPは表示中だけ10秒間隔で補完する。
    // GETの30回/分制限に十分な余裕を残し、非表示タブでは再検証しない。
    refreshInterval: 10000,
    refreshWhenHidden: false,
    refreshWhenOffline: false,
    revalidateOnFocus: true,
  });
  const [text, setText] = useState("");
  const [images, setImages] = useState<string[]>([]);
  // D1: 送信前添付（まだアップロードしていないファイル）。送信時にまとめて上げる。
  const [pendingFiles, setPendingFiles] = useState<{ file: File; url: string; name: string; kind: "image" | "video" | "audio" | "file" }[]>([]);
  const composerRef = useRef<MentionInputHandle>(null);
  const stageFiles = (files: File[]) => {
    const room = 4 - images.length - pendingFiles.length;
    // 2026-12-08 日次 #12: 上限を超えた分は無言で捨てない。何件落としたか知らせる。
    if (room <= 0) {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "画像は4枚までです", kind: "discord" } }));
      return;
    }
    if (files.length > room) {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: `画像は4枚までです。${files.length - room}件は追加しませんでした`, kind: "discord" } }));
    }
    const staged = files.slice(0, room).map((file) => ({
      file,
      url: URL.createObjectURL(file),
      name: file.name,
      kind: (file.type.startsWith("image/") ? "image" : file.type.startsWith("video/") ? "video" : file.type.startsWith("audio/") ? "audio" : "file") as "image" | "video" | "audio" | "file",
    }));
    setPendingFiles((prev) => [...prev, ...staged]);
  };
  const removePendingFile = (url: string) => {
    setPendingFiles((prev) => {
      const target = prev.find((p) => p.url === url);
      if (target) URL.revokeObjectURL(target.url);
      return prev.filter((p) => p.url !== url);
    });
  };
  const [showEmoji, setShowEmoji] = useState(false);
  const [showGif, setShowGif] = useState(false);
  const [showSearch, setShowSearch] = useState(false);
  const [showServerSearch, setShowServerSearch] = useState(false);
  // AI-UI修正 第3波 3-3 (2026-11-27, C-U9): 検索対象の2段セグメント。
  // 「サーバー全体」は既存 ServerSearchModal を入力語引き継ぎで開く
  // （検索ロジックの二重実装を避けるため。詳細は報告書参照）。
  const [searchScope, setSearchScope] = useState<"channel" | "server">("channel");
  const [showPinned, setShowPinned] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  // チャンネル内検索のデバウンス (ServerSearchModal と同じ 300ms)。
  const [debouncedSearchQuery, setDebouncedSearchQuery] = useState("");
  useEffect(() => {
    const t = window.setTimeout(() => setDebouncedSearchQuery(searchQuery), 300);
    return () => window.clearTimeout(t);
  }, [searchQuery]);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editText, setEditText] = useState("");
  const [replyTo, setReplyTo] = useState<any | null>(null);
  const [typingNames, setTypingNames] = useState<string[]>([]);
  const [messageContextMenu, setMessageContextMenu] = useState<{ x: number; y: number; message: any } | null>(null);
  const [reportMessage, setReportMessage] = useState<any>(null);
  const [forwardMessage, setForwardMessage] = useState<any>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const messagesViewportRef = useRef<HTMLDivElement>(null);
  const typingTimers = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const typingStopTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const typingHeartbeatTimer = useRef<ReturnType<typeof setInterval> | null>(null);
  const typingActiveRef = useRef(false);
  // 送信中ガード: Enter 連打で同じメッセージを 2 通送らない (DM・グループと同じ方式)。
  const sendingRef = useRef(false);
  // 2026-12-12 連続スイープ 0541 グループ #7: ピン留めの送信中ガード用
  // (グループ画面の pinningRef と同型。メッセージID単位)。
  const pinningRef = useRef<Set<string>>(new Set());
  const [newMessageCount, setNewMessageCount] = useState(0);
  // 過去メッセージの読み込み（D-2）: 初回は最新50件だけ取り、ボタンを押すたびに
  // さらに古い50件を olderMessages にためる。SWR の再検証（15秒）は最新50件
  // だけを返すため、olderMessages を分離しておかないと読み込んだ過去分が消える。
  const [olderMessages, setOlderMessages] = useState<any[]>([]);
  // 2026-12-08 日次 #5: スローモード残り秒数（コンポーザー表示・送信ボタン無効化用）。
  const slowmodeRemaining = useSlowmodeRemaining(channel, messages, olderMessages, meId, !!canBypassSlowmode);
  const [showNotifMenu, setShowNotifMenu] = useState(false);
  // ブロックしたユーザーのメッセージのうち、表示するを選んだもの。
  const [revealedBlockedIds, setRevealedBlockedIds] = useState<Set<string>>(new Set());
  const [hasMoreHistory, setHasMoreHistory] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [isNearBottom, setIsNearBottom] = useState(true);
  const isNearBottomRef = useRef(true);
  const initialReadAtRef = useRef<string | null>(initialReadAt);
  const restoredScrollKeyRef = useRef<string | null>(null);
  const hasMarkedReadRef = useRef(false);
  // 2026-12-15 日次 #15: 取得開始時のチャンネルと現在値を比べ、切替後に
  // 届いた旧チャンネルの応答を捨てるための現在値。
  const channelIdRef = useRef(channelId);
  channelIdRef.current = channelId;
  // 2026-12-15 日次 #18: hasMoreHistory の初回判定済みチャンネル。
  const historyInitialCheckedRef = useRef<string | null>(null);
  // 「未読にする」で付けた既読抑制：未読のままにしておく間、スクロール監視や
  // 新着による自動既読を止める。最下部から離れる・最新へジャンプ・送信で解除する。
  const suppressAutoMarkRef = useRef(false);
  // ?message=<id> 付きリンクで開いた時のジャンプ（一度だけ）。
  const jumpedToMessageRef = useRef(false);
  // around 取得の進行中・失敗（存在しない/見られない対象は再取得しない）。
  const jumpFetchingRef = useRef(false);
  // 2026-12-08 日次 #19: ?message= ジャンプの失敗時刻（ms）。30 秒経てば再試行する。
  const jumpFailedRef = useRef(0);
  // 返信ジャンプの around 取得で見つからなかった id (再取得しない)。
  // 2026-12-08 日次 #19: 返信ジャンプで失敗した id → 失敗時刻。30 秒経てば再試行する。
  const replyJumpFailedRef = useRef<Map<string, number>>(new Map());
  // 2026-11-24 日次 #9: ジャンプ失敗は無言にしない（削除済み返信元が典型）。
  const toastJumpFailed = () => {
    window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "メッセージが見つかりませんでした", kind: "discord" } }));
  };
  const [channelReadCommitted, setChannelReadCommitted] = useState(false);
  const scrollSaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const meName = (session?.user as any)?.name || "";
  // 直近で届いたメッセージだけポップインさせるための目印(全件に毎回アニメーションを付けると
  // スクロールで再表示するたびにチカチカしてしまうため)
  const [freshMessageId, setFreshMessageId] = useState<string | null>(null);
  const [replyHighlightId, setReplyHighlightId] = useState<string | null>(null);



  const roleByUserId = new Map<string, any>(
    (members || []).map((m: any) => [m.userId, topColorRole(m.roles) || null])
  );
  const iconRoleByUserId = new Map<string, any>(
    (members || []).map((m: any) => [m.userId, topIconRole(m.roles) || null])
  );
  // 2026-12-07 軽量化C班: 行ごとの members.find (O(メンバー数)) を
  // Map 参照 O(1) にする。描画のたびに行数×メンバー数の走査が走っていた。
  const memberByUserId = new Map<string, any>(
    (members || []).map((m: any) => [m.userId, m])
  );

  // 2026-12-13 連続スイープ 2341 #51: 読込中かどうかを保持し、
  // 読込中に「見つかりませんでした」を出さない (第2コピーも同型)。
  const { data: searchResults, error: searchLoadError, isLoading: searchIsLoading, mutate: mutateSearch } = useSWR(
    showSearch && debouncedSearchQuery.trim() ? `/api/channels/${channelId}/messages?q=${encodeURIComponent(debouncedSearchQuery)}` : null,
    fetcher
  );

  // 2026-12-06 日次 #5: チャンネル内検索のページング。API が { results, hasMore }
  // を返すようになったため、先頭ページ＋追加ページをためて「さらに表示」で辿る
  // （サーバー横断検索 ServerSearchModal と同型）。旧形の配列が返ってきた場合も読む。
  const [searchExtra, setSearchExtra] = useState<any[]>([]);
  const [searchExtraHasMore, setSearchExtraHasMore] = useState<boolean | null>(null);
  const [searchLoadingMore, setSearchLoadingMore] = useState(false);
  // 2026-12-08 連続スイープ 0741 #5: 「さらに表示」の世代ガード。
  // クエリ切替で世代を進め、飛行中の旧クエリ応答は破棄する
  // （ServerSearchModal・探索ページと同じ方式）。
  const searchLoadMoreSeqRef = useRef(0);
  // 2026-12-13 連続スイープ 0741 #31: サーバー返却の次カーソルを保持する
  // (一致0件の窓でも窓末尾から次窓へ進める。グループ検索と同じ方式)。
  const searchCursorRef = useRef<{ createdAt: string; id: string } | null>(null);
  useEffect(() => {
    setSearchExtra([]);
    setSearchExtraHasMore(null);
    setSearchLoadingMore(false);
    searchLoadMoreSeqRef.current++;
    searchCursorRef.current = null;
  }, [debouncedSearchQuery]);
  const searchFirstPage: any[] = Array.isArray(searchResults) ? searchResults : (searchResults?.results ?? []);
  const searchFirstHasMore = Array.isArray(searchResults) ? searchFirstPage.length >= 50 : !!searchResults?.hasMore;
  const searchHasMore = searchExtraHasMore ?? searchFirstHasMore;
  const searchList = (() => {
    const seen = new Set<string>();
    const out: any[] = [];
    for (const m of [...searchFirstPage, ...searchExtra]) {
      if (!seen.has(m.id)) { seen.add(m.id); out.push(m); }
    }
    return out;
  })();
  // 2026-12-13 日次 #19: リアクション・編集・削除・ピンの差分更新を検索
  // 結果 (1ページ目 SWR + 追加ページ searchExtra) にも適用する。従来は
  // 本体一覧だけ更新され、検索表示が古いまま残っていた。検索応答は
  // 配列形と { results, hasMore } 形の両方があるため形を保って書き換える。
  const applySearchDiff = (fn: (list: any[]) => any[]) => {
    mutateSearch(
      (prev: any) => (Array.isArray(prev) ? fn(prev) : Array.isArray(prev?.results) ? { ...prev, results: fn(prev.results) } : prev),
      { revalidate: false }
    );
    setSearchExtra((prev: any[]) => fn(prev));
  };
  // 2026-12-13 連続スイープ 0741 #31: 追加ページが無い間は1ページ目
  // 応答の次カーソルを保持する。
  useEffect(() => {
    if (searchExtra.length === 0 && searchResults && !Array.isArray(searchResults)) {
      searchCursorRef.current =
        searchResults.nextCursorCreatedAt && searchResults.nextCursorId
          ? { createdAt: searchResults.nextCursorCreatedAt, id: searchResults.nextCursorId }
          : null;
    }
  }, [searchResults, searchExtra.length]);
  const loadMoreSearch = async () => {
    const last = searchCursorRef.current ?? searchList[searchList.length - 1];
    if (searchLoadingMore || !searchHasMore || !last) return;
    // 2026-12-08 連続スイープ 0741 #5: 世代を進め、応答時に世代が
    // 変わっていれば旧クエリへの混入として破棄する。
    const seq = ++searchLoadMoreSeqRef.current;
    setSearchLoadingMore(true);
    try {
      const res = await fetch(`/api/channels/${channelId}/messages?q=${encodeURIComponent(debouncedSearchQuery)}&before=${encodeURIComponent(last.createdAt)}&beforeId=${encodeURIComponent(last.id)}`);
      const page = await res.json().catch(() => ({}));
      if (!res.ok || (page as any)?.error) throw new Error(String((page as any)?.error || "検索に失敗しました"));
      if (seq !== searchLoadMoreSeqRef.current) return;
      const items: any[] = Array.isArray(page) ? page : (page?.results ?? []);
      const hasMore = Array.isArray(page) ? items.length >= 50 : !!page?.hasMore;
      setSearchExtra((prev) => {
        const seen = new Set([...searchFirstPage, ...prev].map((m: any) => m.id));
        return [...prev, ...items.filter((m: any) => !seen.has(m.id))];
      });
      setSearchExtraHasMore(hasMore);
      searchCursorRef.current =
        !Array.isArray(page) && page?.nextCursorCreatedAt && page?.nextCursorId
          ? { createdAt: page.nextCursorCreatedAt, id: page.nextCursorId }
          : null;
    } catch {
      // 失敗時は hasMore を残し、再試行できるようにする。
    } finally {
      // 2026-12-13 連続スイープ 2341 #51: 世代が進んでいたら新しい
      // 追加取得のフラグを消さない (二重取得の競合防止)。
      if (seq === searchLoadMoreSeqRef.current) setSearchLoadingMore(false);
    }
  };

  useEffect(() => {
    if (!messageContextMenu) return;
    const close = () => setMessageContextMenu(null);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
    };
    window.addEventListener("click", close);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("resize", close);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("resize", close);
    };
  }, [messageContextMenu]);

  // force=true はユーザー操作（最新へジャンプ・送信）による既読化で、
  // 「未読にする」の抑制を解除する。自動既読は force なし。
  const markChannelRead = (force = false) => {
    if (force) suppressAutoMarkRef.current = false;
    if (!force && suppressAutoMarkRef.current) return;
    if (hasMarkedReadRef.current || !channelId) return;
    hasMarkedReadRef.current = true;
    setChannelReadCommitted(true);
    const targetChannelId = channelId;
    // クライアント側キャッシュを即時更新して未読バッジを消す(8秒ポーリング待ち不要)
    // 2026-12-15 日次 #19: 失敗時に巻き戻せるよう更新前の件数を控える。
    let prevCount: number | undefined;
    mutateReadStates((prev: any) => {
      if (!prev) return prev;
      prevCount = (prev.channels || []).find((c: any) => c.channelId === targetChannelId)?.count;
      return {
        ...prev,
        channels: (prev.channels || []).map((c: any) =>
          c.channelId === targetChannelId ? { ...c, count: 0 } : c
        ),
      };
    }, { revalidate: false });
    fetch("/api/read-states", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ channelId: targetChannelId }),
    }).then((res) => {
      // 2026-12-15 日次 #19: HTTP エラーも失敗として扱う。従来は 500 でも
      // 成功扱いで hasMarkedReadRef が残り、二度と再送されなかった。
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      onSeen?.();
      mutateReadStates(); // サーバー確定値で再同期
    }).catch(() => {
      if (channelIdRef.current === targetChannelId) {
        hasMarkedReadRef.current = false;
        setChannelReadCommitted(false);
      }
      // 楽観更新を巻き戻し、サーバー確定値でも再同期する。
      if (prevCount !== undefined) {
        mutateReadStates((prev: any) => {
          if (!prev) return prev;
          return {
            ...prev,
            channels: (prev.channels || []).map((c: any) =>
              c.channelId === targetChannelId ? { ...c, count: prevCount } : c
            ),
          };
        }, { revalidate: false });
      }
      mutateReadStates();
    });
  };

  useEffect(() => {
    initialReadAtRef.current = initialReadAt || null;
    hasMarkedReadRef.current = false;
    setChannelReadCommitted(false);
    restoredScrollKeyRef.current = null;
    setNewMessageCount(0);
    setIsNearBottom(true);
    isNearBottomRef.current = true;
    setOlderMessages([]);
    setHasMoreHistory(true);
    setLoadingMore(false);
    suppressAutoMarkRef.current = false;
    jumpedToMessageRef.current = false;
    jumpFetchingRef.current = false;
    jumpFailedRef.current = 0;
    replyJumpFailedRef.current.clear();
    // 2026-11-22 日次 #1: チャンネル切替時にコンポーザーの下書き・返信先・
    // 添付・編集中・検索もリセットする（残すと別チャンネルへ誤送信したり、
    // 他チャンネルの返信先で 400 になったりする）。pendingFiles の
    // object URL は revoke する。
    setText("");
    setImages([]);
    setPendingFiles((prev) => {
      prev.forEach((p) => URL.revokeObjectURL(p.url));
      return [];
    });
    setReplyTo(null);
    setEditingId(null);
    setEditText("");
    setShowEmoji(false);
    setShowGif(false);
    setShowSearch(false);
    setSearchQuery("");
  }, [channelId, initialReadAt]);

  // 2026-12-15 日次 #18: 初回取得が50件未満なら過去は無い。判定は
  // チャンネルごとの初回だけ (従来は削除で49件になるたび発火し、
  // 再検証で50件に戻っても過去ログが二度と読めなくなっていた)。
  // キャッシュ表示中の再検証完了を待ってから判定する。
  useEffect(() => {
    if (!Array.isArray(messages) || messagesValidating) return;
    if (historyInitialCheckedRef.current === channelId) return;
    historyInitialCheckedRef.current = channelId;
    if (messages.length < 50) setHasMoreHistory(false);
  }, [messages, messagesValidating, channelId]);

  useEffect(() => {
    const s = getSocket();
    // ソケットは接続断のたびにルーム参加状態を失うため、connectのたびに再参加する。
    // 参加完了後に再取得することで、切断中に取り逃したメッセージも補完する。
    const joinChannel = () => {
      // 接続前のemitはバッファされるため、再接続時の古い購読要求や
      // leave要求との競合を避け、connected後だけ現在のroomへ参加する。
      if (!s.connected) return;
      s.emit("join:channel", channelId, (result?: { ok?: boolean }) => {
        if (result?.ok) mutate();
      });
    };
    const joinServer = () => { if (s.connected) s.emit("join:server", serverId); };
    s.on("connect", joinServer);
    joinServer();
    const onServerUpdate = () => mutateServer();
    // メンバーの参加・退出・キックをリアルタイムにメンバー一覧へ反映する
    const onMemberUpdate = () => mutateServer();
    // サーバーが削除された/自分がキックされた時は、見られなくなった画面から退出させる
    const onServerGone = (payload: any) => {
      if (payload?.serverId && payload.serverId !== serverId) return;
      router.replace("/dm");
    };
    s.on("server:member-update", onMemberUpdate);
    s.on("server:deleted", onServerGone);
    s.on("server:update", onServerUpdate);
    s.on("server:channel-update", onServerUpdate);
    s.on("server:role-update", onServerUpdate);
    s.on("server:category-update", onServerUpdate);
    s.on("connect", joinChannel);
    joinChannel();
    const onNew = (msg: any) => {
      if (msg.channelId !== channelId) return;
      const wasNearBottom = isNearBottomRef.current;
      mutate((prev: any[] = []) => (prev.some((m) => m.id === msg.id) ? prev : [...prev, msg]), { revalidate: false });
      setFreshMessageId(msg.id);
      const name = msg.user?.displayName;
      if (name) setTypingNames((prev) => prev.filter((n) => n !== name));
      const isMyMessage = msg.user?.id === meId;
      if (wasNearBottom || isMyMessage) {
        // 自分のメッセージは常に最下部へスクロール
        // D3: Discordと同じく瞬時に追従させる（smooth だと連投時に追いつかない）。
        requestAnimationFrame(() => {
          requestAnimationFrame(() => bottomRef.current?.scrollIntoView({ behavior: "auto", block: "end" }));
        });
        // 自分のメッセージが届いたら未読カウントも消す
        if (isMyMessage || document.visibilityState === "visible") {
          // 末尾付近を見ている最中に届いた新着は、その場で既読にする。
          // (以前は最初の1回しか既読にしなかったため、開いたままのチャンネルに未読が積み上がっていた)
          hasMarkedReadRef.current = false;
          markChannelRead();
        }
      } else {
        setNewMessageCount((count) => count + 1);
      }
    };
    // 2026-11-23 RT-P1-10: リアクションは全件再取得せず差分更新する。
    const onReaction = (data: any) => {
      mutate((prev: any[] = []) => applyChannelReaction(prev, data), { revalidate: false });
      setOlderMessages((prev: any[]) => applyChannelReaction(prev, data));
      applySearchDiff((prev) => applyChannelReaction(prev, data));
    };
    // 2026-11-23 RT-P0-1: 他クライアントの編集・削除を局所更新する。
    // PATCH は user / reactions を含まない生行のため既存メッセージへマージする
    // (DM の dm:edited と同じ方式)。ピン留めの切替も同じ channel:edit で届く。
    const onEdited = (msg: any) => {
      if (!msg?.id || msg.channelId !== channelId) return;
      mutate((prev: any[] = []) => (Array.isArray(prev) ? prev.map((m) => (m.id === msg.id ? { ...m, ...msg } : m)) : prev), { revalidate: false });
      setOlderMessages((prev: any[]) => prev.map((m) => (m.id === msg.id ? { ...m, ...msg } : m)));
      applySearchDiff((prev) => prev.map((m) => (m.id === msg.id ? { ...m, ...msg } : m)));
    };
    const onDeleted = ({ id }: any) => {
      if (!id) return;
      mutate((prev: any[] = []) => (Array.isArray(prev) ? prev.filter((m) => m.id !== id) : prev), { revalidate: false });
      setOlderMessages((prev: any[]) => prev.filter((m) => m.id !== id));
      applySearchDiff((prev) => prev.filter((m) => m.id !== id));
    };
    const onTyping = (data: { channelId: string; userId?: string; name: string; active?: boolean }) => {
      if (data.channelId !== channelId || data.userId === meId) return;
      const timers = typingTimers.current;
      if (data.active === false) {
        if (timers.has(data.name)) clearTimeout(timers.get(data.name)!);
        timers.delete(data.name);
        setTypingNames((prev) => prev.filter((n) => n !== data.name));
        return;
      }
      setTypingNames((prev) => (prev.includes(data.name) ? prev : [...prev, data.name]));
      if (timers.has(data.name)) clearTimeout(timers.get(data.name)!);
      timers.set(data.name, setTimeout(() => {
        setTypingNames((prev) => prev.filter((n) => n !== data.name));
        timers.delete(data.name);
      }, 4000));
    };
    s.on("channel:new", onNew);
    s.on("channel:reaction", onReaction);
    s.on("channel:edit", onEdited);
    s.on("channel:delete", onDeleted);
    s.on("channel:typing", onTyping);
    return () => {
      if (s.connected) s.emit("leave:channel", channelId);
      s.off("connect", joinChannel);
      // チャンネル切替のたびに増えていたリスナー漏れ: これらが無いと
      // server:update 1回で mutateServer() が N 重に走り、無料プランの
      // サーバーを無駄に叩く。
      s.off("connect", joinServer);
      s.off("server:update", onServerUpdate);
      s.off("server:channel-update", onServerUpdate);
      s.off("server:role-update", onServerUpdate);
      s.off("server:category-update", onServerUpdate);
      s.off("server:member-update", onMemberUpdate);
      s.off("server:deleted", onServerGone);
      s.off("channel:new", onNew);
      s.off("channel:reaction", onReaction);
      s.off("channel:edit", onEdited);
      s.off("channel:delete", onDeleted);
      s.off("channel:typing", onTyping);
      typingTimers.current.forEach((t) => clearTimeout(t));
      typingTimers.current.clear();
    };
  }, [channelId, mutate, meId]);

  useEffect(() => {
    const viewport = messagesViewportRef.current;
    if (!viewport) return;
    const update = () => {
      const distance = viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight;
      const near = distance < 96;
      isNearBottomRef.current = near;
      setIsNearBottom(near);
      if (near) {
        setNewMessageCount(0);
        if (messages?.length) markChannelRead();
      } else {
        // 最下部から離れたら「未読にする」の抑制を解除する。
        suppressAutoMarkRef.current = false;
      }
      // D3: 上端までスクロールしたら過去ログを自動で読み込む（Discord。ボタン式のみだった）。
      if (viewport.scrollTop < 200 && hasMoreHistory && !loadingMore && !showSearch) {
        void loadMoreHistory();
      }
      if (scrollSaveTimer.current) clearTimeout(scrollSaveTimer.current);
      scrollSaveTimer.current = setTimeout(() => {
        try {
          // 絶対 scrollTop だけを保存すると、新着でメッセージが増減したときに
          // 全然違う場所へ復元されて「変なところから始まる」ため、
          // 表示中最も上のメッセージIDとオフセットも一緒に保存する（DM と同じ方式）。
          const viewportRect = viewport.getBoundingClientRect();
          let anchorId: string | null = null;
          let anchorOffset = 0;
          for (const node of Array.from(viewport.querySelectorAll("[data-message-id]"))) {
            const rect = (node as HTMLElement).getBoundingClientRect();
            if (rect.bottom > viewportRect.top) {
              anchorId = (node as HTMLElement).dataset.messageId || null;
              anchorOffset = rect.top - viewportRect.top;
              break;
            }
          }
          localStorage.setItem(
            `xcord:channel-scroll:${channelId}`,
            JSON.stringify({ top: viewport.scrollTop, bottomDistance: distance, anchorId, anchorOffset })
          );
        } catch {}
      }, 180);
    };
    update();
    viewport.addEventListener("scroll", update, { passive: true });
    return () => {
      viewport.removeEventListener("scroll", update);
      if (scrollSaveTimer.current) clearTimeout(scrollSaveTimer.current);
    };
  // messages?.length を依存に入れる。無いと effect 内の messages が
  // チャンネル切替直後（SWR 読込前＝undefined）の値のままになり、
  // 最下部にスクロールしても既読化が走らない。
  // showSearch / hasMoreHistory / loadingMore は上端自動読み込みの判定に使うため依存に入れる。
  }, [channelId, messages?.length, showSearch, hasMoreHistory, loadingMore]);

  useEffect(() => {
    if (showSearch || !messages?.length) return;
    requestAnimationFrame(() => {
      const viewport = messagesViewportRef.current;
      if (!viewport) return;
      if (restoredScrollKeyRef.current === channelId) return;
      restoredScrollKeyRef.current = channelId;
      let savedTop: number | null = null;
      let savedAnchorId: string | null = null;
      let savedAnchorOffset = 0;
      let savedBottomDistance: number | null = null;
      try {
        const raw = localStorage.getItem(`xcord:channel-scroll:${channelId}`);
        if (raw !== null) {
          try {
            const parsed = JSON.parse(raw);
            if (parsed && typeof parsed === "object") {
              savedTop = Number.isFinite(Number(parsed.top)) ? Number(parsed.top) : null;
              savedAnchorId = typeof parsed.anchorId === "string" ? parsed.anchorId : null;
              savedAnchorOffset = Number(parsed.anchorOffset) || 0;
              savedBottomDistance = Number.isFinite(Number(parsed.bottomDistance)) ? Number(parsed.bottomDistance) : null;
            } else if (Number.isFinite(Number(raw))) {
              savedTop = Number(raw);
            }
          } catch {
            // 旧形式（数値だけの文字列）
            if (Number.isFinite(Number(raw))) savedTop = Number(raw);
          }
        }
      } catch {}
      const hasUnread = !!initialReadAtRef.current && messages.some((m: any) => new Date(m.createdAt).getTime() > new Date(initialReadAtRef.current as string).getTime());
      // D3: Discordと同じく未読先頭を最優先にする。保存済みスクロール位置は
      // 未読が無い場合のみ使う（未読があるのに会話の途中に着地するのを防ぐ）。
      if (hasUnread) {
        const firstUnread = messages.find((m: any) => new Date(m.createdAt).getTime() > new Date(initialReadAtRef.current as string).getTime());
        const target = firstUnread ? viewport.querySelector(`[data-message-id="${firstUnread.id}"]`) as HTMLElement | null : null;
        target?.scrollIntoView({ block: "start" });
      } else if (savedAnchorId) {
        const anchor = viewport.querySelector(`[data-message-id="${savedAnchorId}"]`) as HTMLElement | null;
        if (anchor) {
          // 前回の位置にあったメッセージへ合わせる（新着が増えても同じ場所から読める）
          viewport.scrollTop += anchor.getBoundingClientRect().top - viewport.getBoundingClientRect().top - savedAnchorOffset;
        } else {
          // 前回の位置にあったメッセージが読み込み範囲（最新50件）の外へ押し出された。
          // 絶対位置で復元すると全然違う場所に着地するため、最新へ戻す。
          bottomRef.current?.scrollIntoView({ behavior: "auto", block: "end" });
        }
      } else if (savedBottomDistance !== null && savedBottomDistance < 96) {
        bottomRef.current?.scrollIntoView({ behavior: "auto", block: "end" });
      } else if (savedTop !== null && savedTop > 0) {
        // 旧形式（数値のみ）の保存値。従来通り絶対位置で復元する。
        viewport.scrollTop = Math.max(0, Math.min(savedTop, viewport.scrollHeight - viewport.clientHeight));
      } else {
        bottomRef.current?.scrollIntoView({ behavior: "auto", block: "end" });
      }
      const distance = viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight;
      const near = distance < 96;
      isNearBottomRef.current = near; setIsNearBottom(near);
    });
  }, [channelId, messages?.length, showSearch]);

  // D3: グローバルショートカット（GlobalShortcuts）からの指示を受け取る。
  useEffect(() => {
    const onSearchOpen = () => setShowSearch(true);
    const onPinsOpen = () => setShowPinned(true);
    const onToggleMembers = () => setShowMembers((v: boolean) => !v);
    const onEmojiOpen = () => setShowEmoji(true);
    window.addEventListener("app:channel-search-open", onSearchOpen);
    window.addEventListener("app:pins-open", onPinsOpen);
    window.addEventListener("app:toggle-members", onToggleMembers);
    window.addEventListener("app:emoji-picker-open", onEmojiOpen);
    return () => {
      window.removeEventListener("app:channel-search-open", onSearchOpen);
      window.removeEventListener("app:pins-open", onPinsOpen);
      window.removeEventListener("app:toggle-members", onToggleMembers);
      window.removeEventListener("app:emoji-picker-open", onEmojiOpen);
    };
  }, [setShowMembers]);

  // D3: Esc 優先順位スタックへ登録する（モーダル → ピッカー → 検索 → 既読化）。
  useEffect(() => {
    if (!showPinned) return;
    return registerEsc({ id: "pinned-messages", priority: 100, close: () => { setShowPinned(false); return true; } });
  }, [showPinned]);
  useEffect(() => {
    if (!showEmoji) return;
    return registerEsc({ id: "emoji-picker", priority: 60, close: () => { setShowEmoji(false); return true; } });
  }, [showEmoji]);
  useEffect(() => {
    if (!showGif) return;
    return registerEsc({ id: "gif-picker", priority: 60, close: () => { setShowGif(false); return true; } });
  }, [showGif]);
  useEffect(() => {
    if (!showSearch) return;
    return registerEsc({ id: "channel-search", priority: 50, close: () => { setShowSearch(false); setSearchQuery(""); return true; } });
  }, [showSearch]);
  // D3: Esc の最終段。何も開いていなければチャンネルを既読にする（Discord）。
  // 入力候補・メッセージ編集中はそちらの Esc に任せる。
  useEffect(() => {
    return registerEsc({
      id: "channel-mark-read",
      priority: 0,
      close: () => {
        if (document.querySelector(".suggest-list")) return false;
        if (document.querySelector("[data-editing-message]")) return false;
        markChannelRead(true);
        return true;
      },
    });
  }, [channelId]);

  const jumpToLatest = () => {
    setNewMessageCount(0);
    isNearBottomRef.current = true;
    setIsNearBottom(true);
    // D3: Discordと同じく瞬時に移動する。
    bottomRef.current?.scrollIntoView({ behavior: "auto", block: "end" });
    markChannelRead(true);
  };

  // さらに古いメッセージを読み込む。追加した分だけスクロール位置を補正して、
  // 読んでいた場所が飛ばないようにする。読み込んだ分を返す（jumpToFirstUnread
  // が未読を見つけるまで繰り返し呼ぶため。base を渡すとその一覧の先頭から辿る）。
  const loadMoreHistory = async (base?: any[]): Promise<any[]> => {
    if (!messages?.length || loadingMore || !hasMoreHistory) return [];
    // 2026-12-15 日次 #15: 取得中にチャンネルを切り替えたら応答を捨てる。
    const reqChannelId = channelId;
    setLoadingMore(true);
    const viewport = messagesViewportRef.current;
    const prevHeight = viewport?.scrollHeight || 0;
    const prevTop = viewport?.scrollTop || 0;
    try {
      const merged = base ?? [...olderMessages, ...messages];
      const oldest = merged[0];
      const older = await fetcher(
        `/api/channels/${reqChannelId}/messages?before=${encodeURIComponent(oldest.createdAt)}&beforeId=${oldest.id}`
      );
      if (channelIdRef.current !== reqChannelId) return [];
      if (!Array.isArray(older)) return [];
      if (older.length < 50) setHasMoreHistory(false);
      if (older.length === 0) return [];
      const prevIds = new Set(merged.map((m: any) => m.id));
      const fresh = older.filter((m: any) => !prevIds.has(m.id));
      if (fresh.length === 0) return [];
      setOlderMessages((prev) => [...fresh, ...prev]);
      requestAnimationFrame(() => {
        if (viewport && channelIdRef.current === reqChannelId) viewport.scrollTop = prevTop + (viewport.scrollHeight - prevHeight);
      });
      return fresh;
    } finally {
      if (channelIdRef.current === reqChannelId) setLoadingMore(false);
    }
  };

  const jumpToFirstUnread = async () => {
    const viewport = messagesViewportRef.current;
    if (!viewport || !initialReadAtRef.current) return jumpToLatest();
    const isUnread = (m: any) => new Date(m.createdAt).getTime() > new Date(initialReadAtRef.current as string).getTime();
    // 最新 50 件だけでなく読み込み済みの過去分も探す。未読がそれより古い場合は
    // 見つかるまで過去を読み込む（無ければ最新へ）。
    let list = [...olderMessages, ...(Array.isArray(messages) ? messages : [])];
    let target = list.find(isUnread);
    let guard = 0;
    while (!target && hasMoreHistory && guard < 20) {
      guard += 1;
      const fresh = await loadMoreHistory(list);
      if (!fresh.length) break;
      list = [...fresh, ...list];
      target = list.find(isUnread);
    }
    if (!target) return jumpToLatest();
    // 読み込んだ直後は DOM に無い場合があるため、次の描画を待ってから探す。
    requestAnimationFrame(() => {
      const el = viewport.querySelector(`[data-message-id="${target.id}"]`) as HTMLElement | null;
      // D3: Discordと同じく瞬時に移動する。
      if (el) el.scrollIntoView({ behavior: "auto", block: "start" });
      else jumpToLatest();
    });
    setNewMessageCount(0);
  };

  const stopTyping = () => {
    typingActiveRef.current = false;
    if (typingStopTimer.current) { clearTimeout(typingStopTimer.current); typingStopTimer.current = null; }
    if (typingHeartbeatTimer.current) { clearInterval(typingHeartbeatTimer.current); typingHeartbeatTimer.current = null; }
    const s = getSocket();
    if (s.connected) s.emit("channel:typing", { channelId, active: false });
  };

  const startTyping = () => {
    const s = getSocket();
    if (!s.connected || !meId) return;
    if (!typingActiveRef.current) {
      typingActiveRef.current = true;
      s.emit("channel:typing", { channelId, active: true });
    }
    if (typingStopTimer.current) clearTimeout(typingStopTimer.current);
    typingStopTimer.current = setTimeout(stopTyping, 3500);
    if (!typingHeartbeatTimer.current) {
      typingHeartbeatTimer.current = setInterval(() => {
        if (!typingActiveRef.current || !text.trim()) return;
        const socket = getSocket();
        if (socket.connected) socket.emit("channel:typing", { channelId, active: true });
      }, 2500);
    }
  };

  const handleTextChange = (v: string) => {
    setText(v);
    if (!v.trim()) stopTyping();
    else startTyping();
  };

  useEffect(() => () => { stopTyping(); }, [channelId]);

  const send = async (opts?: { text?: string; images?: string[]; keepDraft?: boolean }) => {
    // 2026-12-08 日次 #5: スローモード中は送信しない（サーバーの 429 より先に止める）。
    if (slowmodeRemaining > 0) {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: `スローモード中です。あと${slowmodeRemaining}秒待ってください`, kind: "discord" } }));
      return;
    }
    const content = opts?.text ?? text;
    const baseImages = opts?.images ?? images;
    if (!content.trim() && baseImages.length === 0 && pendingFiles.length === 0) return;
    if (sendingRef.current) return;
    sendingRef.current = true;
    // 2026-12-13 日次 #13: 送信開始時点の下書きを控える。成功時に無条件で
    // 消すと、送信中に入力した次の下書きまで消えていた。現在値が控えた
    // 値と一致する項目だけ消す (下の成功時処理)。
    const draftSnapshot = { text, images, replyTo, pendingFiles };
    // D1: 添付は送信時にまとめてアップロードする（選んだ瞬間には上げない）。
    let finalImages = baseImages;
    if (pendingFiles.length > 0 && !opts?.images) {
      try {
        const { urls, errors, dropped } = await uploadAttachments(pendingFiles.map((p) => p.file), "channels", Math.max(0, 4 - baseImages.length));
        // 2026-12-08 日次 #12: 上限で落とした添付があれば知らせる（upload.ts が返す dropped）。
        if (dropped > 0) {
          window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: `画像は4枚までです。${dropped}件は追加しませんでした`, kind: "discord" } }));
        }
        if (errors.length > 0) {
          window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: errors[0], kind: "discord" } }));
          sendingRef.current = false;
          return;
        }
        finalImages = [...baseImages, ...urls];
      } catch {
        window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "添付のアップロードに失敗しました", kind: "discord" } }));
        sendingRef.current = false;
        return;
      }
    }
    const finalText = runChatCommand(content) ?? content;
    try {
      const res = await fetch(`/api/channels/${channelId}/messages`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: finalText, images: finalImages, replyToId: replyTo?.id || null }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        const unicodeMatches = finalText.match(/\p{Extended_Pictographic}/gu) || [];
        const customMatches = finalText.match(/:[a-zA-Z0-9_]+:/g) || [];
        [...unicodeMatches, ...customMatches].forEach(recordEmojiUse);
        if (!opts?.keepDraft) {
          // 2026-12-13 日次 #13: 送信中に書き換わった項目は残す。
          setText((prev) => (prev === draftSnapshot.text ? "" : prev));
          setImages((prev) => (prev === draftSnapshot.images ? [] : prev));
          setReplyTo((prev: any) => ((prev?.id ?? null) === (draftSnapshot.replyTo?.id ?? null) ? null : prev));
          setPendingFiles((prev) => {
            const sent = new Set(draftSnapshot.pendingFiles);
            prev.forEach((p) => { if (sent.has(p)) URL.revokeObjectURL(p.url); });
            return prev.filter((p) => !sent.has(p));
          });
        }
        stopTyping();
        // 送信後は既読リセット(送信前ガードをリセットし、次の既読更新を通す)
        hasMarkedReadRef.current = false;
        markChannelRead(true);
        playUiSound("send");
        const { _notif, ...msg } = data;
        mutate((prev: any[] = []) => (prev.some((m) => m.id === msg.id) ? prev : [...prev, msg]), { revalidate: false });
        // 自分が送ったメッセージは必ず最下部へスクロール
        // D3: Discordと同じく瞬時に追従させる（smooth だと連投時に追いつかない）。
        requestAnimationFrame(() => {
          requestAnimationFrame(() => bottomRef.current?.scrollIntoView({ behavior: "auto", block: "end" }));
        });
      } else {
        const msg = (data as any)?.error || "メッセージの送信に失敗しました。もう一度お試しください。";
        window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: msg, kind: "discord" } }));
      }
    } catch {
      // 通信失敗も無言にしない (DM・グループと同じトースト)。
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "メッセージの送信に失敗しました。もう一度お試しください。", kind: "discord" } }));
    } finally {
      sendingRef.current = false;
    }
  };

  const react = async (messageId: string, emoji: string) => {
    recordEmojiUse(emoji);
    const res = await fetch(`/api/channels/${channelId}/messages/${messageId}/reaction`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ emoji }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok) {
      // 2026-11-23 RT-P1-10: 全件再取得せず、自分のリアクションも差分で即時反映する。
      // サーバーからの channel:reaction エコーも同じ差分更新で、重複しても同じ結果になる。
      const payload = { messageId, emoji, reacted: typeof (data as any)?.reacted === "boolean" ? (data as any).reacted : true, userId: meId };
      mutate((prev: any[] = []) => applyChannelReaction(prev, payload), { revalidate: false });
      setOlderMessages((prev: any[]) => applyChannelReaction(prev, payload));
      applySearchDiff((prev) => applyChannelReaction(prev, payload));
    }
    else {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: (data as any)?.error || "リアクションに失敗しました。", kind: "discord" } }));
    }
  };

  // D1: 絵文字はカーソル位置へそのまま挿入する（Unicode は生文字、
  // カスタム絵文字はピッカー側が渡す :name: のまま）。旧実装は文末追記＋
  // コロン囲みで「:😀:」のまま送られるバグがあった。閉じる処理と
  // フォーカス復帰は EmojiPicker（制御モード）＋ insertAtCursor が行う。
  const insertEmoji = (token: string) => {
    composerRef.current?.insertAtCursor(token);
  };

  // D1: GIF は選んだら即送信する（Discord と同じ）。下書きテキストは残す。
  const addGif = (gif: { url: string; title: string }) => {
    setShowGif(false);
    void send({ text: "", images: [gif.url], keepDraft: true });
  };

  const startEdit = (m: any) => { setEditingId(m.id); setEditText(m.content); };
  const saveEdit = async () => {
    if (!editingId) return;
    try {
      const res = await fetch(`/api/channels/${channelId}/messages/${editingId}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ content: editText }),
      });
      const data = await res.json().catch(() => ({}));
      // 2026-11-23 RT-P0-1: 全件再取得せず、編集結果を局所更新する。
      // サーバーからの channel:edit エコーも同じ置換で、重複しても同じ結果になる。
      if (res.ok) {
        setEditingId(null);
        const updated = data as any;
        if (updated?.id) {
          mutate((prev: any[] = []) => (Array.isArray(prev) ? prev.map((m) => (m.id === updated.id ? { ...m, ...updated } : m)) : prev), { revalidate: false });
          setOlderMessages((prev: any[]) => prev.map((m) => (m.id === updated.id ? { ...m, ...updated } : m)));
          applySearchDiff((prev) => prev.map((m) => (m.id === updated.id ? { ...m, ...updated } : m)));
        } else { mutate(); }
      }
      else {
        window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: (data as any)?.error || "メッセージの編集に失敗しました。", kind: "discord" } }));
      }
    } catch {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "メッセージの編集に失敗しました。", kind: "discord" } }));
    }
  };
  const deleteMessage = async (msgId: string, skipConfirm = false) => {
    if (!skipConfirm && !confirm("このメッセージを削除しますか?")) return;
    try {
      const res = await fetch(`/api/channels/${channelId}/messages/${msgId}`, { method: "DELETE" });
      if (res.ok) {
        mutate((prev: any[] = []) => prev.filter((m) => m.id !== msgId), { revalidate: false });
        setOlderMessages((prev: any[]) => prev.filter((m) => m.id !== msgId));
        applySearchDiff((prev) => prev.filter((m) => m.id !== msgId));
      }
      else {
        const data = await res.json().catch(() => ({}));
        window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: (data as any)?.error || "メッセージの削除に失敗しました。", kind: "discord" } }));
      }
    } catch {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "メッセージの削除に失敗しました。", kind: "discord" } }));
    }
  };
  const copyMessageText = async (message: any) => {
    if (!message?.content?.trim()) return;
    try {
      await navigator.clipboard.writeText(message.content);
    } finally {
      setMessageContextMenu(null);
    }
  };
  const copyAttachmentUrl = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
    } finally {
      setMessageContextMenu(null);
    }
  };
  const copyMessageLink = async (message: any) => {
    try {
      const url = `${window.location.origin}${window.location.pathname}?message=${message.id}`;
      await navigator.clipboard.writeText(url);
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "メッセージリンクをコピーしました", kind: "discord" } }));
    } finally {
      setMessageContextMenu(null);
    }
  };
  const copyMessageId = async (message: any) => {
    try {
      await navigator.clipboard.writeText(message.id);
    } finally {
      setMessageContextMenu(null);
    }
  };
  // メッセージを未読に戻す：そのメッセージの直前まで既読位置を巻き戻す。
  // markChannelRead の自動既読が打ち消さないよう、最下部から離れるまで抑制する。
  const markUnread = async (m: any) => {
    // 2026-12-13 日次 #25: 巻き戻しは対象の1ミリ秒前まで。1秒前だと
    // 直前の別メッセージまで未読に戻っていた。
    const at = new Date(new Date(m.createdAt).getTime() - 1).toISOString();
    suppressAutoMarkRef.current = true;
    try {
      await fetch("/api/read-states", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ channelId, lastReadAt: at }),
      });
    } catch {}
    mutateReadStates?.();
  };
  const togglePin = async (m: any) => {
    if (pinningRef.current.has(m.id)) return;
    pinningRef.current.add(m.id);
    try {
      const res = await fetch(`/api/channels/${channelId}/messages/${m.id}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ pinned: !m.pinned }),
      });
      if (res.ok) {
        // 2026-11-23 RT-P0-1: 全件再取得せず、ピン留め結果を局所更新する
        // (channel:edit エコーも同じ置換)。
        const updated = await res.json().catch(() => null);
        if ((updated as any)?.id) {
          mutate((prev: any[] = []) => (Array.isArray(prev) ? prev.map((m) => (m.id === (updated as any).id ? { ...m, ...updated } : m)) : prev), { revalidate: false });
          setOlderMessages((prev: any[]) => prev.map((m) => (m.id === (updated as any).id ? { ...m, ...updated } : m)));
          applySearchDiff((prev) => prev.map((m) => (m.id === (updated as any).id ? { ...m, ...updated } : m)));
        } else { mutate(); }
      }
      else {
        const data = await res.json().catch(() => ({}));
        window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: (data as any)?.error || "ピン留めの変更に失敗しました。", kind: "discord" } }));
      }
    } catch {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "ピン留めの変更に失敗しました。", kind: "discord" } }));
    } finally {
      pinningRef.current.delete(m.id);
    }
  };

  const beginReply = (m: any) => {
    setReplyTo(m);
    setEditingId(null);
  };

  const jumpToReply = (replyId: string) => {
    const scrollToReply = () => {
      const el = messagesViewportRef.current?.querySelector(`[data-message-id="${replyId}"]`) as HTMLElement | null;
      if (!el) return;
      el.scrollIntoView({ behavior: "smooth", block: "center" });
      setReplyHighlightId(replyId);
      window.setTimeout(() => setReplyHighlightId((current) => current === replyId ? null : current), 1500);
    };
    if (messagesViewportRef.current?.querySelector(`[data-message-id="${replyId}"]`)) { scrollToReply(); return; }
    // 未読込メッセージは ?message= ジャンプと同じ around 取得で読み込んでからスクロールする。
    const replyFailedAt = replyJumpFailedRef.current.get(replyId);
    if (jumpFetchingRef.current || (replyFailedAt !== undefined && Date.now() - replyFailedAt < 30_000)) return;
    jumpFetchingRef.current = true;
    // 2026-12-15 日次 #15: 取得中にチャンネルを切り替えたら応答を捨てる。
    const reqChannelId = channelId;
    void (async () => {
      try {
        const res = await fetch(`/api/channels/${reqChannelId}/messages?around=${encodeURIComponent(replyId)}`);
        if (channelIdRef.current !== reqChannelId) return;
        if (!res.ok) { replyJumpFailedRef.current.set(replyId, Date.now()); toastJumpFailed(); return; }
        const around = await res.json().catch(() => []);
        if (channelIdRef.current !== reqChannelId) return;
        if (!Array.isArray(around) || around.length === 0 || !around.some((m: any) => m.id === replyId)) {
          replyJumpFailedRef.current.set(replyId, Date.now());
          toastJumpFailed();
          return;
        }
        setOlderMessages((prev: any[]) => {
          const seen = new Set<string>();
          const all = [...prev, ...around].filter((m: any) => (seen.has(m.id) ? false : (seen.add(m.id), true)));
          all.sort((a: any, b: any) => {
            const d = new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
            return d !== 0 ? d : (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
          });
          return all;
        });
        replyJumpFailedRef.current.delete(replyId);
        requestAnimationFrame(() => { if (channelIdRef.current === reqChannelId) requestAnimationFrame(scrollToReply); });
      } catch {
        if (channelIdRef.current !== reqChannelId) return;
        replyJumpFailedRef.current.set(replyId, Date.now());
        toastJumpFailed();
      } finally {
        if (channelIdRef.current === reqChannelId) jumpFetchingRef.current = false;
      }
    })();
  };

  // ?message=<id> 付きリンクで開いた時、そのメッセージへジャンプする。
  // 対象が最新 50 件に無い場合（検索結果ジャンプ等）は、対象を含む前後 25 件を
  // around で読み込んでからジャンプする。olderMessages に足すので SWR の
  // 再検証（15 秒）でも消えない。
  useEffect(() => {
    if (!messages?.length || jumpedToMessageRef.current || (jumpFailedRef.current && Date.now() - jumpFailedRef.current < 30_000)) return;
    let targetId: string | null = null;
    try { targetId = new URLSearchParams(window.location.search).get("message"); } catch {}
    if (!targetId) return;
    const loaded = messages.some((m: any) => m.id === targetId) || olderMessages.some((m: any) => m.id === targetId);
    if (loaded) {
      jumpedToMessageRef.current = true;
      jumpToReply(targetId);
      return;
    }
    if (jumpFetchingRef.current) return;
    jumpFetchingRef.current = true;
    // 2026-12-15 日次 #15: 取得中にチャンネルを切り替えたら応答を捨てる。
    const reqChannelId = channelId;
    void (async () => {
      try {
        const res = await fetch(`/api/channels/${reqChannelId}/messages?around=${encodeURIComponent(targetId)}`);
        if (channelIdRef.current !== reqChannelId) return;
        if (!res.ok) { jumpFailedRef.current = Date.now(); toastJumpFailed(); return; }
        const around = await res.json().catch(() => []);
        if (channelIdRef.current !== reqChannelId) return;
        if (!Array.isArray(around) || around.length === 0 || !around.some((m: any) => m.id === targetId)) {
          jumpFailedRef.current = Date.now();
          toastJumpFailed();
          return;
        }
        setOlderMessages((prev: any[]) => {
          const seen = new Set<string>();
          const all = [...prev, ...around].filter((m: any) => (seen.has(m.id) ? false : (seen.add(m.id), true)));
          all.sort((a: any, b: any) => {
            const d = new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
            return d !== 0 ? d : (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
          });
          return all;
        });
      } catch {
        if (channelIdRef.current !== reqChannelId) return;
        jumpFailedRef.current = Date.now();
        toastJumpFailed();
      } finally {
        if (channelIdRef.current === reqChannelId) jumpFetchingRef.current = false;
      }
    })();
  }, [messages?.length, olderMessages.length, channelId]);

  // スマホ(hover非対応端末)では、常時表示だとメッセージ一覧が操作ボタンだらけでギチギチに
  // なってしまうため、タップしたメッセージだけピン留め・編集などのバーを開く。
  const [activeActionsId, setActiveActionsId] = useState<string | null>(null);

  // 検索時は検索結果、そのまま。普段は「読み込んだ過去分 + 最新50件」を
  // id 重複なしでつなげる（SWR の再検証で最新分が置き換わっても過去分は残る）。
  // 403 等で {error} が返った場合の表示用（配列以外は一覧にしない）。
  const messagesError = !Array.isArray(messages) && (messages as any)?.error ? String((messages as any).error) : null;
  const mergedMessages = (() => {
    if (!messages) return messages;
    if (!Array.isArray(messages)) return [];
    if (!olderMessages.length) return messages;
    // 2026-12-15 日次 #14: around 取得分が最新50件と重なると、古いコピーが
    // 本来の位置より前に表示され編集・ピン状態も古い方が勝っていた。
    // id 重複は messages (最新) 側を優先し、createdAt→id で全体を並べ直す。
    const byId = new Map<string, any>();
    for (const m of olderMessages) byId.set(m.id, m);
    for (const m of messages) byId.set(m.id, m);
    return [...byId.values()].sort((a: any, b: any) => {
      const d = new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
      return d !== 0 ? d : (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    });
  })();
  const searchError = !Array.isArray(searchResults) && (searchResults as any)?.error ? String((searchResults as any).error) : searchLoadError ? "検索に失敗しました" : null;
  const list = showSearch && debouncedSearchQuery.trim() ? searchList : mergedMessages;
  // 2026-11-24 日次 #10: 検索表示中かどうか（行クリックの挙動を切り替える）。
  const isSearchMode = showSearch && !!debouncedSearchQuery.trim();
  // ↑キーで直前の自分のメッセージを編集する（Discordと同じ）。入力中は発火しない。
  const editLastOwnMessage = () => {
    if (text.trim() || images.length > 0 || pendingFiles.length > 0) return;
    const mine = [...(mergedMessages || [])].reverse().find((m: any) => m.user?.id === meId && !m.isSystem);
    if (mine) startEdit(mine);
  };
  const authorPopoverProps = {
    meId, ownerId, serverRoles, friendIds, canKick, canBan, canTimeout, canManageRoles, myTopRolePosition,
    kickMember, banMember, timeoutMember, clearTimeout: clearTimeoutProp, assignRole, unassignRole,
    memberPresence, memberActivities,
  };

  return (
    <section className="flex-1 min-w-0 flex flex-col overflow-hidden bg-primary">
      <header className="channel-header-safe border-b border-app px-3 flex items-center gap-2 min-h-[48px]">
        <button onClick={() => setShowChannels(true)} className="text-muted hover:text-primary md:hidden -ml-1" title="サーバー・チャンネル一覧に戻る" aria-label="サーバー・チャンネル一覧に戻る">
          <ChevronLeft size={22} />
        </button>
        <Hash size={24} className="text-muted shrink-0" />
        <div className="min-w-0 flex-1 flex items-center gap-2">
          <div className="font-semibold truncate text-base">{channelName}</div>
          {/* チャンネルトピック：未設定のときは表示しない。 */}
          {channel?.isNsfw && <span className="shrink-0 rounded bg-red-500/20 text-red-400 text-[11px] font-bold px-1.5 py-0.5">NSFW</span>}
          {channel?.isAnnouncement && <span className="shrink-0 rounded bg-tertiary text-muted text-[11px] font-bold px-1.5 py-0.5">お知らせ</span>}
          {channel?.topic && (
            <span className="hidden lg:inline text-xs text-muted truncate" title={channel.topic}>{channel.topic}</span>
          )}
        </div>
        {/* N-10 (C班 2026-11-24): トピックとツールの区切り（本家と同じ）。 */}
        <span className="hidden lg:block w-px self-stretch my-2.5 border-l border-app" aria-hidden="true" />
        <div className="ml-auto flex items-center gap-1.5 shrink-0">
          <div className="relative">
            <Tooltip label="通知設定" side="bottom">
              <button onClick={() => setShowNotifMenu((v) => !v)} className={`header-icon-btn ${showNotifMenu ? "is-active" : ""}`} aria-label="通知設定">
                {channelNotifyLevel === "none" ? <BellOff size={24} /> : <Bell size={24} />}
              </button>
            </Tooltip>
            {showNotifMenu && (
              <>
                <div className="fixed inset-0 z-40" onClick={() => setShowNotifMenu(false)} />
                <div className="absolute right-0 top-full mt-1 z-50 w-48 bg-secondary border border-app rounded max-h-[calc(100dvh-5rem)] overflow-y-auto shadow-xl py-1 text-sm text-muted">
                  <div className="px-3 py-1.5 text-xs text-muted uppercase">このチャンネルの通知</div>
                  {NOTIFY_OPTIONS.map((opt) => (
                    <button key={opt.value} onClick={() => { setShowNotifMenu(false); onChannelNotify(opt.value); }} className={`w-full text-left px-3 py-1.5 hover:bg-[#5865f2] hover:text-white flex items-center justify-between ${channelNotifyLevel === opt.value ? "text-primary font-medium" : "text-muted"}`}>
                      {opt.label}
                      {channelNotifyLevel === opt.value && <Check size={14} />}
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
          <Tooltip label="ピン留めされたメッセージ" side="bottom">
            <button onClick={() => setShowPinned(true)} className={`header-icon-btn ${showPinned ? "is-active" : ""}`} aria-label="ピン留めされたメッセージ">
              <Pin size={24} />
            </button>
          </Tooltip>
          <Tooltip label="検索" side="bottom">
            <button onClick={() => { setShowSearch((v) => !v); setSearchScope("channel"); }} className={`header-icon-btn ${showSearch ? "is-active" : ""}`} aria-label="検索">
              <Search size={24} />
            </button>
          </Tooltip>
          <Tooltip label="メンバー" side="bottom">
            <button onClick={() => setShowMembers(!showMembers)} className={`header-icon-btn ${showMembers ? "is-active" : ""}`} aria-label="メンバー">
              <Users size={24} />
            </button>
          </Tooltip>
          {!channel?.threadOfId && (
            <Tooltip label="スレッド" side="bottom">
              <button onClick={() => setShowThreads(true)} className={`header-icon-btn ${showThreads ? "is-active" : ""}`} aria-label="スレッド一覧">
                <MessagesSquare size={24} />
              </button>
            </Tooltip>
          )}
        </div>
      </header>
      {showSearch && (
        <div className="border-b border-app p-2 flex items-center gap-2">
          <div className="flex items-center rounded-md bg-tertiary p-0.5 shrink-0" role="tablist" aria-label="検索対象">
            <button type="button" role="tab" aria-selected={searchScope === "channel"} onClick={() => setSearchScope("channel")} className={`px-2 py-1 rounded text-xs ${searchScope === "channel" ? "bg-secondary text-primary font-medium shadow-sm" : "text-muted hover:text-primary"}`}>このチャンネル</button>
            <button type="button" role="tab" aria-selected={searchScope === "server"} onClick={() => { setSearchScope("server"); setShowServerSearch(true); }} className={`px-2 py-1 rounded text-xs ${searchScope === "server" ? "bg-secondary text-primary font-medium shadow-sm" : "text-muted hover:text-primary"}`}>サーバー全体</button>
          </div>
          <input autoFocus className="input flex-1 min-w-0" placeholder={'このチャンネル内を検索（from:名前 / 空白入りは from:"名前 苗字" / has:画像・ボイス / since:日付）'} value={searchQuery} onChange={(e) => setSearchQuery(e.target.value)} />
          <button onClick={() => { setShowSearch(false); setSearchQuery(""); setSearchScope("channel"); }} className="text-muted hover:text-primary"><X size={16} /></button>
        </div>
      )}
      {showServerSearch && <ServerSearchModal serverId={serverId} initialQuery={searchQuery} onClose={() => { setShowServerSearch(false); setSearchScope("channel"); }} />}
      <div ref={messagesViewportRef} tabIndex={-1} className="flex-1 overflow-y-auto py-2 chat-message-scroll">
        {showSearch && debouncedSearchQuery.trim() && searchIsLoading && <div className="text-muted text-center">検索中…</div>}
        {showSearch && debouncedSearchQuery.trim() && !searchIsLoading && !searchError && list?.length === 0 && <div className="text-muted text-center">「{debouncedSearchQuery}」に一致するメッセージは見つかりませんでした</div>}
        {showSearch && debouncedSearchQuery.trim() && searchError && <div className="text-muted text-center">{searchError}</div>}
        {!showSearch && messages?.length > 0 && hasMoreHistory && (
          <button type="button" className="load-more-history" onClick={() => loadMoreHistory()} disabled={loadingMore}>
            {loadingMore ? "読み込み中…" : "さらに古いメッセージを読み込む"}
          </button>
        )}
        {!showSearch && !channelReadCommitted && initialReadAtRef.current && mergedMessages?.some((m: any) => new Date(m.createdAt).getTime() > new Date(initialReadAtRef.current as string).getTime()) && !isNearBottom && (
          <button type="button" className="new-message-jump" onClick={jumpToFirstUnread}>
            <span className="new-message-jump-dot" />
            {mergedMessages?.filter((m: any) => new Date(m.createdAt).getTime() > new Date(initialReadAtRef.current as string).getTime()).length || 0}件の新着メッセージ
            <ChevronDown size={16} />
          </button>
        )}
        {!showSearch && messagesError && (
          <div className="px-3 py-6 text-center text-sm text-muted">{messagesError}</div>
        )}
        {!showSearch && !messagesError && list?.length === 0 && <ChannelWelcome channel={channel} />}
        {/* D4: チャンネル切替時のスケルトン（messages 未取得の間だけ表示） */}
        {!showSearch && !messagesError && !messages && !messagesLoadError && <ChannelMessageSkeleton />}
        {!showSearch && messagesLoadError && (
          <div className="px-3 py-6 text-center text-sm text-muted">メッセージを読み込めませんでした。通信状態を確認して再度お試しください。</div>
        )}
        {!showSearch && channel?.threadOfId && channel?.rootMessage && (
          <div className="mx-3 mt-2 mb-1 rounded-lg border border-app bg-secondary p-3 text-sm">
            <div className="text-xs text-muted mb-1">スレッドの元メッセージ · {channel.rootMessage.user?.displayName || "ユーザー"}</div>
            <div className="break-words line-clamp-3">{channel.rootMessage.content}</div>
          </div>
        )}
        {list?.map((m: any, idx: number) => {
          const reactions = aggregateReactions(m.reactions, meId);
          const isMine = m.user.id === meId;
          // Webhook からの投稿（B-43）。表示名・アイコンは Webhook のものを使う。
          const isWebhook = !!m.webhookId;
          const authorName = m.webhookName || m.user.displayName;
          const authorAvatarUrl = m.webhookAvatarUrl || m.user.avatarUrl;
          const authorKey = m.webhookId || m.user.id;
          const isEditing = editingId === m.id;
          // 伝言ゲームの案内・結果メッセージは content に 【game:<id>】の目印を持つ。
          // 目印は表示から取り除き、代わりに「参加する / 結果を見る」ボタンを出す。
          const gameIdFromMsg = m.isSystem ? extractGameIdFromContent(m.content) : null;
          const prevMsg = !(showSearch && searchQuery.trim()) ? list[idx - 1] : null;
          // D3: グルーピング条件を Discord と同じにする（7分以内・返信付きは不参加・日付またぎで分断）。
          const grouped = !!prevMsg && (prevMsg.webhookId || prevMsg.user.id) === authorKey &&
            !m.replyTo &&
            isSameDay(prevMsg.createdAt, m.createdAt) &&
            new Date(m.createdAt).getTime() - new Date(prevMsg.createdAt).getTime() < 7 * 60 * 1000;
          const firstUnread = !showSearch && !!initialReadAtRef.current && !!list?.length && new Date(m.createdAt).getTime() > new Date(initialReadAtRef.current).getTime() && (idx === 0 || new Date(list[idx - 1]?.createdAt || 0).getTime() <= new Date(initialReadAtRef.current).getTime());
          // 日付区切り（Discord と同じく日が変わるたびに表示。検索時は出さない）。
          const showDateDivider = !showSearch && (idx === 0 || !isSameDay(list[idx - 1]?.createdAt, m.createdAt));
          // ブロックしたユーザーのメッセージは内容を隠し、折りたたみ表示にする（Discord と同じ）。
          const isBlockedMsg = blockedUserIds?.has(m.user.id) && !revealedBlockedIds.has(m.id);
          const replyAuthorId = m.replyTo?.user?.id || m.replyTo?.sender?.id;
          const isBlockedReply = !!replyAuthorId && blockedUserIds?.has(replyAuthorId) && !revealedBlockedIds.has(m.replyTo.id);
          if (isBlockedMsg) {
            return (
              <Fragment key={m.id}>
                {showDateDivider && <DiscordDateDivider date={m.createdAt} />}
                <div className="flex items-center gap-2 px-3 py-1 text-xs text-muted">
                  <Ban size={13} /> ブロックしたユーザーのメッセージ
                  <button type="button" onClick={() => setRevealedBlockedIds((prev) => new Set(prev).add(m.id))} className="underline hover:text-primary">表示する</button>
                </div>
              </Fragment>
            );
          }
          return (
            <Fragment key={m.id}>
            {showDateDivider && <DiscordDateDivider date={m.createdAt} />}
            {firstUnread && <div className="discord-new-divider"><span>新着メッセージ</span></div>}
            <div
              data-message-id={m.id}
              className={`message-row flex gap-4 group ${meName && typeof m.content === "string" && m.content.toLowerCase().includes("@" + meName.toLowerCase()) ? "is-mentions-me" : ""} ${grouped ? "grouped mt-0" : "mt-2.5"} ${m.id === freshMessageId ? "msg-pop-in" : ""} ${replyHighlightId === m.id ? "is-reply-highlight" : ""} ${activeActionsId === m.id ? "actions-tapped" : ""} ${isSearchMode ? "cursor-pointer" : ""}`}
              onAnimationEnd={() => { if (m.id === freshMessageId) setFreshMessageId(null); }}
              onClick={(e) => {
                // 2026-11-24 日次 #10: 検索表示中の行クリックは検索を閉じて
                // 文脈へジャンプする（既存の jumpToReply を流用）。
                // ボタン類（返信参照・プロフィール・操作バー）は stopPropagation
                // 済みか button 要素のため、ここには届かない。
                if (isSearchMode) {
                  if ((e.target as HTMLElement).closest("button, a, input, textarea, select")) return;
                  setShowSearch(false);
                  setSearchQuery("");
                  window.setTimeout(() => jumpToReply(m.id), 50);
                  return;
                }
                if (typeof window !== "undefined" && window.matchMedia("(hover: none)").matches) {
                  setActiveActionsId((prev) => (prev === m.id ? null : m.id));
                }
              }}
              onContextMenu={(e) => {
                e.preventDefault();
                setMessageContextMenu({ x: e.clientX, y: e.clientY, message: m });
              }}
            >
              {grouped && !m.isSystem && <span className="message-timestamp-hover absolute left-4 top-0 pointer-events-none" title={new Date(m.createdAt).toLocaleString("ja-JP")}>{formatShortTime(new Date(m.createdAt))}</span>}
              {m.isSystem ? (
                <div className="w-10 shrink-0" aria-hidden />
              ) : grouped ? (
                <div className="w-10 shrink-0" aria-hidden />
              ) : isWebhook ? (
                <Avatar src={authorAvatarUrl} name={authorName} size={40} decoration={m.user.avatarDecoration} />
              ) : (
                <MessageAuthorPopover user={m.user} member={memberByUserId.get(m.user.id)} colorRole={roleByUserId.get(m.user.id)} {...authorPopoverProps}>
                  <Avatar src={authorAvatarUrl} name={authorName} size={40} decoration={m.user.avatarDecoration} />
                </MessageAuthorPopover>
              )}
              <div className="flex-1 min-w-0">
                {!grouped && !m.isSystem && (
                  <div className="flex items-baseline gap-2">
                    {isWebhook ? (
                      <span className="font-medium inline-flex items-center gap-1">
                        {authorName}
                        <span className="text-[11px] font-bold bg-[#5865f2] text-white rounded px-1 py-px leading-none">BOT</span>
                      </span>
                    ) : (
                    <MessageAuthorPopover user={m.user} member={memberByUserId.get(m.user.id)} colorRole={roleByUserId.get(m.user.id)} {...authorPopoverProps}>
                      <span className={`${isGradientRole(roleByUserId.get(m.user.id)) ? "role-gradient-text" : ""} font-medium hover:underline cursor-pointer inline-flex items-center gap-1`}
                        style={getRoleTextStyle(roleByUserId.get(m.user.id))}>
                        {authorName}
                        {m.user?.isBot && <span className="text-[11px] font-bold bg-[#5865f2] text-white rounded px-1 py-px leading-none">BOT</span>}
                        <RoleIcon role={iconRoleByUserId.get(m.user.id)} size={15} />
                      </span>
                    </MessageAuthorPopover>
                    )}
                    <span className="text-xs text-muted" title={new Date(m.createdAt).toLocaleString("ja-JP")}>{formatFullTime(new Date(m.createdAt))}</span>
                    {m.pinned && <Pin size={11} className="text-muted" />}
                  </div>
                )}
                {grouped && m.pinned && (
                  <div className="flex items-baseline gap-1.5">
                    {m.pinned && <Pin size={11} className="text-muted" />}
                  </div>
                )}
                {m.replyTo && (isBlockedReply ? (
                  <div className="text-xs text-muted">ブロックしたユーザーのメッセージへの返信</div>
                ) : (
                  <ReplyReference message={m.replyTo} mine={isMine} onClick={() => jumpToReply(m.replyTo.id)} />
                ))}
                {m.forwardedFrom && (
                  <div className="text-xs text-muted flex items-center gap-1 mb-0.5">
                    <Forward size={12} /> 転送：{m.forwardedFrom.channel?.name ? `#${m.forwardedFrom.channel.name}` : ""} の {m.forwardedFrom.user?.displayName || m.forwardedFrom.user?.username || "ユーザー"} のメッセージ
                  </div>
                )}
                {threadByRootId.get(m.id) && (
                  <button
                    type="button"
                    className="text-xs text-[var(--accent)] hover:underline flex items-center gap-1 mb-0.5"
                    onClick={() => router.push(`/servers/${serverId}/channels/${threadByRootId.get(m.id).id}`)}
                  >
                    <MessagesSquare size={12} /> スレッド：{threadByRootId.get(m.id).name}（{threadByRootId.get(m.id).messageCount}件）
                  </button>
                )}
                {isEditing ? (
                  <div className="flex gap-2 mt-1">
                    <textarea className="input flex-1" rows={Math.min(8, Math.max(1, editText.split("\n").length))} value={editText} onChange={(e) => setEditText(e.target.value)}
                      onKeyDown={(e) => { if (e.nativeEvent.isComposing) return; if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); saveEdit(); } if (e.key === "Escape") setEditingId(null); }} autoFocus data-editing-message />
                    <button className="btn text-sm" onClick={saveEdit}>保存</button>
                    <button className="btn-ghost text-sm" onClick={() => setEditingId(null)}>キャンセル</button>
                  </div>
                ) : (
                  <div className={`message-content break-words pr-12 ${m.isSystem ? "system-message-content" : ""}`} style={{ fontSize: 16, lineHeight: "22px" }}>
                    <MentionText content={gameIdFromMsg ? stripGameMarker(m.content) : m.content} allowSpecialMentions edited={!!m.editedAt} />
                    {gameIdFromMsg && (
                      <GameInviteCard gameId={gameIdFromMsg} onOpen={(id) => onOpenGame?.(id)} />
                    )}
                  </div>
                )}
                <AttachmentGrid urls={m.images} maxSize={360} />
                <ReactionBar reactions={reactions} onToggle={(emoji) => react(m.id, emoji)} showAddButton={false} />
                {!isEditing && !m.isSystem && (
                  <div className="message-actions-bar" role="toolbar" aria-label="メッセージの操作" onClick={(e) => e.stopPropagation()}>
                    {/* N-11 (C班 2026-11-24): ツールバー直置きのクイックリアクション行（本家と同じく1タップで反応）。 */}
                    {(["👍", "❤️", "😂"] as const).map((emoji) => (
                      <Tooltip key={emoji} label={`${emoji}でリアクション`} side="top"><button onClick={() => react(m.id, emoji)} className="message-action-btn text-base leading-none" aria-label={`${emoji}でリアクション`}>{emoji}</button></Tooltip>
                    ))}
                    <span className="message-actions-divider" aria-hidden />
                    <span className="message-action-emoji-picker" onClick={(e) => e.stopPropagation()}>
                      <EmojiPicker align="right" onSelect={(emoji) => react(m.id, emoji)} />
                    </span>
                    <Tooltip label="返信" side="top"><button onClick={() => beginReply(m)} className="message-action-btn" aria-label="返信"><CornerUpLeft size={16} /></button></Tooltip>
                    {isMine && <Tooltip label="編集" side="top"><button onClick={() => startEdit(m)} className="message-action-btn" aria-label="編集"><Pencil size={16} /></button></Tooltip>}
                    <Tooltip label="その他" side="top"><button onClick={(e) => { e.stopPropagation(); setMessageContextMenu({ x: e.clientX, y: e.clientY, message: m }); }} className="message-action-btn" aria-label="その他の操作"><MoreVertical size={16} /></button></Tooltip>
                  </div>
                )}
              </div>
            </div>
            </Fragment>
          );
        })}
        {/* 2026-12-06 日次 #5: 検索結果が 50 件で打ち切られないよう、続きが
            あれば「さらに表示」で古い一致へ辿る（サーバー横断検索と同型）。 */}
        {isSearchMode && searchHasMore && (
          <button type="button" className="load-more-history" onClick={() => void loadMoreSearch()} disabled={searchLoadingMore}>
            {searchLoadingMore ? "読み込み中…" : "さらに表示"}
          </button>
        )}
        <div ref={bottomRef} />
        {newMessageCount > 0 && !isNearBottom && (
          <button type="button" className="new-message-jump new-message-jump-latest" onClick={jumpToLatest}>
            <span className="new-message-jump-dot" />
            {newMessageCount}件の新着メッセージ
            <ChevronDown size={16} />
          </button>
        )}
      </div>
      {messageContextMenu && (
        <>
          <button type="button" className="fixed inset-0 z-40 cursor-default" aria-label="メッセージメニューを閉じる" />
          <div
            className="fixed z-50 min-w-[240px] overflow-hidden rounded border border-app bg-secondary text-muted shadow-2xl py-1"
            style={{
              left: Math.max(12, Math.min(messageContextMenu.x, typeof window !== "undefined" ? window.innerWidth - 252 : messageContextMenu.x)),
              top: Math.max(12, Math.min(messageContextMenu.y, typeof window !== "undefined" ? window.innerHeight - 400 : messageContextMenu.y)),
            }}
            onClick={(e) => e.stopPropagation()}
          >
            {/* クイックリアクション */}
            <div className="flex items-center gap-1 px-2 py-1.5">
              {(["👍", "❤️", "😂", "😮", "😢", "🙏"] as const).map((emoji) => (
                <button
                  key={emoji}
                  type="button"
                  onClick={() => { react(messageContextMenu.message.id, emoji); setMessageContextMenu(null); }}
                  className="flex-1 rounded-md py-1 text-base leading-none hover:bg-[#5865f2]"
                  title={`${emoji}でリアクション`}
                >
                  {emoji}
                </button>
              ))}
            </div>
            <div className="mx-3 my-1 border-t border-app" />
            <button
              type="button"
              onClick={() => { beginReply(messageContextMenu.message); setMessageContextMenu(null); }}
              className="w-full flex items-center gap-2 px-3 py-2 text-sm text-left hover:bg-[#5865f2] hover:text-white"
            >
              <CornerUpLeft size={14} /> 返信する
            </button>
            <button
              type="button"
              onClick={() => { setForwardMessage(messageContextMenu.message); setMessageContextMenu(null); }}
              className="w-full flex items-center gap-2 px-3 py-2 text-sm text-left hover:bg-[#5865f2] hover:text-white"
            >
              <Forward size={14} /> 転送する
            </button>
            {!messageContextMenu.message.isSystem && (
              <button
                type="button"
                onClick={() => { const msg = messageContextMenu.message; setMessageContextMenu(null); void createThread(msg); }}
                className="w-full flex items-center gap-2 px-3 py-2 text-sm text-left hover:bg-[#5865f2] hover:text-white"
              >
                <MessagesSquare size={14} /> スレッドを作成
              </button>
            )}
            {messageContextMenu.message.user?.id === meId && (
              <button
                type="button"
                onClick={() => { startEdit(messageContextMenu.message); setMessageContextMenu(null); }}
                className="w-full flex items-center gap-2 px-3 py-2 text-sm text-left hover:bg-[#5865f2] hover:text-white"
              >
                <Pencil size={14} /> メッセージを編集
              </button>
            )}
            <button
              type="button"
              onClick={() => { togglePin(messageContextMenu.message); setMessageContextMenu(null); }}
              className="w-full flex items-center gap-2 px-3 py-2 text-sm text-left hover:bg-[#5865f2] hover:text-white"
            >
              <Pin size={14} /> {messageContextMenu.message.pinned ? "ピン留めを外す" : "ピン留めする"}
            </button>
            <button
              type="button"
              onClick={() => { markUnread(messageContextMenu.message); setMessageContextMenu(null); }}
              className="w-full flex items-center gap-2 px-3 py-2 text-sm text-left hover:bg-[#5865f2] hover:text-white"
            >
              <Mail size={14} /> 未読にする
            </button>
            <div className="mx-3 my-1 border-t border-app" />
            <button
              type="button"
              onClick={() => copyMessageLink(messageContextMenu.message)}
              className="w-full flex items-center gap-2 px-3 py-2 text-sm text-left hover:bg-[#5865f2] hover:text-white"
            >
              <Link2 size={14} /> メッセージリンクをコピー
            </button>
            <button
              type="button"
              onClick={() => copyMessageId(messageContextMenu.message)}
              className="w-full flex items-center gap-2 px-3 py-2 text-sm text-left hover:bg-[#5865f2] hover:text-white"
            >
              <Hash size={14} /> メッセージIDをコピー
            </button>
            {messageContextMenu.message.content?.trim() && (
              <button
                type="button"
                onClick={() => copyMessageText(messageContextMenu.message)}
                className="w-full flex items-center gap-2 px-3 py-2 text-sm text-left hover:bg-[#5865f2] hover:text-white"
              >
                <Copy size={14} /> メッセージをコピー
              </button>
            )}
            {(messageContextMenu.message.images || []).map((url: string, index: number) => (
              <button
                key={`${url}-${index}`}
                type="button"
                onClick={() => copyAttachmentUrl(url)}
                className="w-full flex items-center gap-2 px-3 py-2 text-sm text-left hover:bg-[#5865f2] hover:text-white"
              >
                <ExternalLink size={14} /> 添付リンクをコピー{(messageContextMenu.message.images || []).length > 1 ? ` ${index + 1}` : ""}
              </button>
            ))}
            {(messageContextMenu.message.user?.id === meId || canManageMessages) && (
              <>
                <div className="mx-3 my-1 border-t border-app" />
                <button
                  type="button"
                  onClick={() => { setMessageContextMenu(null); deleteMessage(messageContextMenu.message.id); }}
                  className="w-full flex items-center gap-2 px-3 py-2 text-sm text-left text-[#f23f43] hover:bg-[#f23f43] hover:text-white"
                >
                  <Trash2 size={14} /> メッセージを削除
                </button>
              </>
            )}
            <button
              type="button"
              onClick={() => { setReportMessage(messageContextMenu.message); setMessageContextMenu(null); }}
              className="w-full flex items-center gap-2 px-3 py-2 text-sm text-left hover:bg-[#5865f2] hover:text-white"
            >
              <Flag size={14} /> 通報する
            </button>
          </div>
        </>
      )}
      {reportMessage && <ReportModal targetType="channel_message" targetId={reportMessage.id} targetLabel={`${reportMessage.user?.displayName || reportMessage.user?.username || "メッセージ"}のメッセージ`} onClose={() => setReportMessage(null)} />}
      {showThreads && <ThreadListModal serverId={serverId} channelId={channelId} channelName={channelName} meId={meId} canManage={canManageChannels} onOpen={(id: string) => router.push(`/servers/${serverId}/channels/${id}`)} onClose={() => setShowThreads(false)} />}
      {forwardMessage && <ForwardMessageModal serverId={serverId} message={forwardMessage} onClose={() => setForwardMessage(null)} />}
      <div className="typing-strip min-h-[24px] px-1" aria-live="polite" aria-atomic="true">
        {typingNames.length > 0 && (
          <span className="typing-strip-pill">
            <span className="typing-strip-dots">
              <span /><span /><span />
            </span>
            <span>{formatTypingLabel(typingNames)}</span>
          </span>
        )}
      </div>
      {channel?.archivedAt ? (
        <div className="border-t border-app p-4 text-center text-sm text-muted">
          このスレッドはアーカイブされています。
          {(channel.createdById === meId || canManageChannels) && (
            <button className="btn ml-2" onClick={unarchiveThread}>アーカイブを解除</button>
          )}
        </div>
      ) : canSendMessages === false ? (
        <div className="border-t border-app p-4 text-center text-sm text-muted">{announcementReadOnly ? "お知らせチャンネルには管理者のみ投稿できます" : "このチャンネルではメッセージを送信できません"}</div>
      ) : (
      <div className="chat-composer relative mobile-composer-shell channel-composer">
        {(slowmodeRemaining > 0 || text.trim().length > 0) && (
          <div className="flex items-center justify-between px-3 pt-1.5 text-[11px] text-muted">
            <span>{slowmodeRemaining > 0 ? `スローモード中です。あと${slowmodeRemaining}秒待ってください` : ""}</span>
            <span>{text.trim().length > 0 ? `${text.trim().length} / 2000` : ""}</span>
          </div>
        )}
        {showEmoji && <EmojiPicker open={showEmoji} onClose={() => setShowEmoji(false)} onSelect={insertEmoji} />}
        {showGif && <GifPicker onSelect={addGif} onClose={() => setShowGif(false)} />}
        {replyTo && (
          <div className="chat-composer-reply">
            <ReplyComposerBanner message={replyTo} onClear={() => setReplyTo(null)} />
          </div>
        )}
        {(images.length > 0 || pendingFiles.length > 0) && (
          <div className="chat-composer-attachments">
            <ImageUploadButton images={images} setImages={setImages} folder="channels" deferUpload onFilesSelected={stageFiles} />
              {pendingFiles.length > 0 && (
                <div className="flex gap-2 mt-2 flex-wrap">
                  {pendingFiles.map((p) => (
                    <div key={p.url} className="relative w-20 h-20">
                      {p.kind === "image" && <img src={p.url} className="w-full h-full object-cover rounded-lg" alt="" />}
                      {p.kind === "video" && <video src={p.url} className="w-full h-full object-cover rounded-lg bg-black" muted />}
                      {p.kind === "audio" && (
                        <div className="w-full h-full rounded-lg border border-app bg-tertiary/50 flex flex-col items-center justify-center gap-1 px-1">
                          <Mic size={18} />
                          <span className="text-[11px] text-muted truncate w-full text-center">{p.name}</span>
                        </div>
                      )}
                      {p.kind === "file" && (
                        <div className="w-full h-full rounded-lg border border-app bg-tertiary/50 flex flex-col items-center justify-center gap-1 px-1">
                          <FileText size={18} />
                          <span className="text-[11px] text-muted truncate w-full text-center">{p.name}</span>
                        </div>
                      )}
                      <button type="button" onClick={() => removePendingFile(p.url)}
                        className="absolute -top-1.5 -right-1.5 bg-red-500 rounded-full p-0.5 text-white">
                        <X size={12} />
                      </button>
                    </div>
                  ))}
                </div>
              )}
          </div>
        )}
        {/* 2026-12-12 日次 #2 (通知班): @everyone/@here 入力時に到達人数を送信前に警告する。
            @everyone は権限チェック済みの全体送信で上限なしのため、誤爆防止の表示。 */}
        {canSpecialMention && /(^|[^a-z0-9_])@everyone(?![a-z0-9_])/i.test(text) && (
          <div className="text-xs text-muted px-1 pb-1">全体メンション：このサーバーのメンバー {(membersTotal || members.length)} 人全員に通知が届きます（このチャンネルを見られるメンバーのみ）。</div>
        )}
        {canSpecialMention && !/(^|[^a-z0-9_])@everyone(?![a-z0-9_])/i.test(text) && /(^|[^a-z0-9_])@here(?![a-z0-9_])/i.test(text) && (
          <div className="text-xs text-muted px-1 pb-1">全体メンション：オンライン中のメンバー全員に通知が届きます。</div>
        )}
        <div className="chat-composer-row">
          {images.length === 0 && <ImageUploadButton images={images} setImages={setImages} folder="channels" deferUpload onFilesSelected={stageFiles} />}
          {/* AI-UI修正 第2波 (2026-11-27): 伝言ゲームはヘッダーから入力欄の左へ移動。
              進行中があればそれを開き、無ければ新規作成フォームを開く。 */}
          <ChannelGameButton channelId={channelId} onOpenGame={onOpenGame} />
          <MentionInput
            ref={composerRef}
            className="chat-composer-input"
            placeholder={`#${channelName} にメッセージを送信`}
            value={text}
            onChange={handleTextChange}
            onSubmit={send}
            onFocus={() => { if (text.trim()) startTyping(); }}
            onBlur={() => { setTimeout(() => { if (!text.trim()) stopTyping(); }, 120); }}
            allowSpecialMentions={canSpecialMention}
            maxLength={2000}
            mobileEnterCreatesNewLine
            submitOnEnter
            multiline
            onFiles={stageFiles}
            serverMembers={members}
            serverRoles={serverRoles}
            channels={channels}
            onArrowUp={editLastOwnMessage}
          />
          <button onClick={() => setShowEmoji((v) => !v)} className="chat-composer-icon-btn" title="絵文字" aria-label="絵文字">
            <Smile size={20} />
          </button>
          <button onClick={() => setShowGif((v) => !v)} className="chat-composer-icon-btn" title="GIF" aria-label="GIF">
            <span className="text-[11px] font-extrabold leading-none">GIF</span>
          </button>
          <VoiceMessageRecorder folder="channels" disabled={images.length + pendingFiles.length >= 4} onRecorded={(url) => setImages((current) => [...current, url].slice(0, 4))} />
                    <button className="chat-composer-send shrink-0" onClick={() => send()} disabled={(!text.trim() && images.length === 0 && pendingFiles.length === 0) || slowmodeRemaining > 0} aria-label="送信"><Send size={16} /></button>
        </div>
      </div>
      )}
      {showPinned && <PinnedMessagesModal channelId={channelId} onClose={() => setShowPinned(false)} onJump={(id) => { setShowPinned(false); jumpToReply(id); }} onUnpin={(m) => togglePin(m)} />}
    </section>
  );
}

// メッセージ送信者の名前/アイコンをクリックすると、Xの個人プロフィールへ飛ぶのではなく
// まずこのサーバー用のプロフィール(ロール・モデレーション操作等)をポップオーバー表示する。
// メッセージ一覧も overflow-y-auto なので、MemberRow と同じく FloatingPanel で portal 表示する。
function MessageAuthorPopover({
  user, member, colorRole, children,
  meId, ownerId, serverRoles, friendIds, canKick, canBan, canTimeout, canManageRoles, myTopRolePosition, memberPresence, memberActivities,
  kickMember, banMember, timeoutMember, clearTimeout, assignRole, unassignRole,
}: { user: any; member?: any; colorRole?: any; children: React.ReactNode } & Record<string, any>) {
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLButtonElement>(null);
  const isSelf = user.id === meId;
  const isTargetOwner = user.id === ownerId;
  const timedOutUntil = member?.timeoutUntil ? new Date(member.timeoutUntil) : null;
  const isTimedOut = !!(timedOutUntil && timedOutUntil.getTime() > Date.now());
  const canModerateTarget = !!member && !isSelf && !isTargetOwner;
  const iconRole = topIconRole(member?.roles);

  return (
    <div className="relative inline-block">
      <button ref={anchorRef} type="button" onClick={() => setOpen((v) => !v)} className="align-middle">
        {children}
      </button>
      <FloatingPanel open={open} onClose={() => setOpen(false)} anchorRef={anchorRef} align="start" width={272}>
        <ServerProfileCard
          targetUser={user}
          presence={memberPresence?.[user.id]}
          activities={memberActivities?.[user.id] || []}
          joinedAt={member?.joinedAt}
          colorRole={colorRole || null}
          iconRole={iconRole}
          isTargetOwner={isTargetOwner}
          isSelf={isSelf}
          isTimedOut={isTimedOut}
          timedOutUntil={timedOutUntil}
          roles={member?.roles}
          serverRoles={serverRoles}
          canManageRoles={!!member && canManageRoles}
          myTopRolePosition={myTopRolePosition}
          canModerateTarget={canModerateTarget}
          canKick={canKick}
          canBan={canBan}
          canTimeout={canTimeout}
          isFriend={friendIds?.has(user.id)}
          onKick={() => { kickMember(member.id); setOpen(false); }}
          onBan={() => { banMember(member.id); setOpen(false); }}
          onSetTimeout={(minutes: number) => { timeoutMember(member.id, minutes); setOpen(false); }}
          onClearTimeout={() => { clearTimeout(member.id); setOpen(false); }}
          onAssignRole={(roleId: string) => assignRole(member.id, roleId)}
          onUnassignRole={(roleId: string) => unassignRole(member.id, roleId)}
          onClose={() => setOpen(false)}
        />
      </FloatingPanel>
    </div>
  );
}

// 2026-12-08 日次 #5: スローモード残り時間。自分の最新送信時刻（読み込み済み
// の最新 50 件＋過去分）から残り秒数を出す。迂回権限者・未設定時は 0。
// 残りがある間だけ 1 秒ごとに刻む。
function useSlowmodeRemaining(channel: any, messages: any, olderMessages: any[], meId: string | undefined, canBypass: boolean): number {
  const slowmodeSeconds = channel?.slowmodeSeconds || 0;
  const [now, setNow] = useState(() => Date.now());
  const lastOwnSentAt = useMemo(() => {
    let latest = 0;
    const all = [...(olderMessages || []), ...(Array.isArray(messages) ? messages : [])];
    for (const m of all) {
      if (m?.userId === meId && m?.createdAt) {
        const t = new Date(m.createdAt).getTime();
        if (Number.isFinite(t) && t > latest) latest = t;
      }
    }
    return latest;
  }, [messages, olderMessages, meId]);
  const remaining = !slowmodeSeconds || canBypass || !lastOwnSentAt ? 0 : Math.max(0, Math.ceil(slowmodeSeconds - (now - lastOwnSentAt) / 1000));
  const active = remaining > 0;
  useEffect(() => {
    if (!active) return;
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, [active]);
  return remaining;
}

// 2026-12-08 日次 #11: 行クリックで該当メッセージへジャンプし、ピン外しボタンも付ける。
function PinnedMessagesModal({ channelId, onClose, onJump, onUnpin }: { channelId: string; onClose: () => void; onJump?: (messageId: string) => void; onUnpin?: (message: any) => Promise<void> | void }) {
  const { data: pinned, mutate } = useSWR(`/api/channels/${channelId}/messages/pinned`, fetcher);
  const pinnedError = !Array.isArray(pinned) && (pinned as any)?.error ? String((pinned as any).error) : null;
  return (
    <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50" onClick={onClose}>
      <div className="card w-[420px] max-w-[calc(100vw-2rem)] max-h-[70dvh] flex flex-col" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between mb-3">
          <h3 className="font-bold flex items-center gap-2"><Pin size={16} /> ピン留めされたメッセージ</h3>
          <button onClick={onClose} className="text-muted hover:text-primary"><X size={18} /></button>
        </div>
        <div className="overflow-y-auto flex-1 space-y-3">
          {pinnedError && <div className="text-sm text-red-400">{pinnedError}</div>}
          {!pinnedError && pinned?.length === 0 && <div className="text-sm text-muted">ピン留めされたメッセージはありません</div>}
          {Array.isArray(pinned) && pinned.map((m: any) => (
            <div key={m.id} className="flex gap-2 rounded-lg p-1 cursor-pointer hover:bg-tertiary" onClick={() => onJump?.(m.id)}>
              <Avatar src={m.user.avatarUrl} name={m.user.displayName} size={28} />
              <div className="min-w-0 flex-1">
                <div className="text-sm font-medium">{m.user.displayName} <span className="text-xs text-muted font-normal" title={new Date(m.createdAt).toLocaleString("ja-JP")}>{formatFullTime(new Date(m.createdAt))}</span></div>
                {m.replyTo && <ReplyReference message={m.replyTo} className="mb-2" />}
                <div className="text-sm break-words">{m.content}</div>
              </div>
              <button type="button" title="ピン留めを外す" aria-label="ピン留めを外す" className="shrink-0 self-start text-muted hover:text-primary p-1" onClick={async (e) => { e.stopPropagation(); await onUnpin?.(m); void mutate(); }}>
                <X size={14} />
              </button>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
function VoiceChannelPanel({
  channelId, channelName, channel, channelNotifyLevel, onChannelNotify, serverId, meId, meName, meDisplayName, meAvatarUrl, setShowChannels, memberPresence, memberActivities, voiceParticipants = [],
  members, membersTotal, channels, canManageMessages, canSendMessages, canBypassSlowmode, canSpecialMention, serverRoles, ownerId, friendIds, blockedUserIds,
  canKick, canBan, canTimeout, canManageRoles, myTopRolePosition, mutateReadStates,
  kickMember, banMember, timeoutMember, clearTimeout: clearTimeoutProp, assignRole, unassignRole,
}: any) {
  const {
    joined, channelId: activeChannelId, localStream, localScreenStream, peers,
    videoEnabled, audioEnabled, screenSharing, deafened, callElapsedSec,
    join, leave, toggleVideo, toggleAudio, toggleScreenShare, toggleDeafen,
    noiseSuppression, toggleNoiseSuppression, pttEnabled, setPttEnabled, pttActive,
    switchAudioInput, switchVideoInput,
    joining, stageAudience,
  } = useVoiceCall();
  const localVideoRef = useRef<HTMLVideoElement>(null);
  const isThisChannel = joined && activeChannelId === channelId;
  // 参加前は peers が空のため、voice:state の参加者一覧で人数を出す。
  // 参加中は WebRTC の peers + 自分が正確なためそちらを使う。
  const participantCount = isThisChannel ? peers.length + 1 : (voiceParticipants?.length || 0);
  // 自分のアバターも、相手と同じく話している時だけ緑のリングを光らせる
  const myMicLevel = useMicLevel(isThisChannel ? localStream : null, isThisChannel && audioEnabled && !deafened);
  // 画面共有はカメラタイルとは別の専用エリアに大きく表示する（Discord と同じ配置）。
  // 共有者の映像トラックは共有画面そのものなので、タイル側はアバター表示になる。
  // 複数人が同時に共有している場合はタブで切り替える。
  const shares: { id: string; name: string; stream: MediaStream | null; isLocal: boolean }[] = [
    ...(isThisChannel && screenSharing && localScreenStream
      ? [{ id: "local", name: meDisplayName || meName, stream: localScreenStream as MediaStream, isLocal: true }]
      : []),
    ...(isThisChannel
      ? peers
          .filter((p: any) => p.screenSharing && p.stream)
          .map((p: any) => ({ id: p.socketId, name: p.displayName || p.name, stream: p.stream as MediaStream, isLocal: false }))
      : []),
  ];
  const [activeShareId, setActiveShareId] = useState<string | null>(null);
  const activeShare = shares.find((s) => s.id === activeShareId) ?? shares[0] ?? null;
  // Discordのボイスチャンネル同様、通話画面の右側にこのチャンネル専用のテキストチャットを開閉できる
  const [showChat, setShowChat] = useState(false);
  const [showNotifMenu, setShowNotifMenu] = useState(false);

  useEffect(() => {
    if (localVideoRef.current && localStream) localVideoRef.current.srcObject = localStream;
  }, [localStream]);

  // ページを離れても(ホームやDMなどに移動しても)接続は維持される。切断はユーザーが明示的に行うまで継続。

  // 参加失敗時は VoiceCallContext がトーストを出す。ここでは拒否を握りつぶし、
  // 未処理の promise rejection をコンソールに出さない。
  const handleJoin = (video: boolean) => {
    void join(
      { channelId, channelName, serverId },
      meId,
      meName,
      video,
      {
        displayName: meDisplayName || meName,
        avatarUrl: meAvatarUrl || undefined,
      }
    ).catch(() => {});
  };

  return (
    <section className="flex-1 flex min-w-0 bg-primary">
      <div className="flex-1 flex flex-col min-w-0">
        <header className="channel-header-safe border-b border-app px-3 flex items-center gap-2 min-h-[48px]">
          <button onClick={() => setShowChannels(true)} className="text-muted hover:text-primary md:hidden -ml-1" title="サーバー・チャンネル一覧に戻る" aria-label="サーバー・チャンネル一覧に戻る">
            <ChevronLeft size={22} />
          </button>
          <Volume2 size={24} className="text-muted shrink-0" />
          <div className="font-semibold truncate min-w-0">{channelName}</div>
          {channel?.isNsfw && <span className="shrink-0 rounded bg-red-500/20 text-red-400 text-[11px] font-bold px-1.5 py-0.5">NSFW</span>}
          {channel?.isAnnouncement && <span className="shrink-0 rounded bg-tertiary text-muted text-[11px] font-bold px-1.5 py-0.5">お知らせ</span>}
          {channel?.topic && <span className="hidden lg:inline text-xs text-muted truncate" title={channel.topic}>{channel.topic}</span>}
          <span className="text-muted text-sm ml-2 shrink-0">{participantCount}人が参加中{` / 上限${channel?.userLimit ? Math.min(25, channel.userLimit) : 25}人`}{isThisChannel ? `・通話中 ${formatCallDuration(callElapsedSec)}` : ""}</span>
          <div className="relative ml-auto">
            <Tooltip label="通知設定" side="bottom">
              <button onClick={() => setShowNotifMenu((v) => !v)} className={`header-icon-btn ${showNotifMenu ? "is-active" : ""}`} aria-label="通知設定">
                {channelNotifyLevel === "none" ? <BellOff size={24} /> : <Bell size={24} />}
              </button>
            </Tooltip>
            {showNotifMenu && (
              <>
                <div className="fixed inset-0 z-40" onClick={() => setShowNotifMenu(false)} />
                <div className="absolute right-0 top-full mt-1 z-50 w-48 bg-secondary border border-app rounded max-h-[calc(100dvh-5rem)] overflow-y-auto shadow-xl py-1 text-sm text-muted">
                  <div className="px-3 py-1.5 text-xs text-muted uppercase">このチャンネルの通知</div>
                  {NOTIFY_OPTIONS.map((opt) => (
                    <button key={opt.value} onClick={() => { setShowNotifMenu(false); onChannelNotify(opt.value); }} className={`w-full text-left px-3 py-1.5 hover:bg-[#5865f2] hover:text-white flex items-center justify-between ${channelNotifyLevel === opt.value ? "text-primary font-medium" : "text-muted"}`}>
                      {opt.label}
                      {channelNotifyLevel === opt.value && <Check size={14} />}
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
          <Tooltip label={showChat ? "テキストチャットを閉じる" : "テキストチャットを開く"} side="bottom">
            <button
              onClick={() => setShowChat((v) => !v)}
              className={`header-icon-btn ${showChat ? "is-active" : ""}`}
              aria-label={showChat ? "テキストチャットを閉じる" : "テキストチャットを開く"}
            >
              <MessageCircle size={24} />
            </button>
          </Tooltip>
        </header>

        <div className="flex-1 overflow-y-auto p-6">
          {channel?.type === "stage" && (
            <StagePanel channelId={channelId} serverId={serverId} meId={meId} />
          )}
          {joined && !isThisChannel && (
            <div className="mb-4 text-sm text-muted bg-tertiary/40 rounded-lg p-3">
              現在、別のボイスチャンネルに接続中です。このチャンネルに参加すると、そちらの接続は切断されます。
            </div>
          )}
          {isThisChannel && (
            <div className="max-w-5xl mx-auto mb-3">
              <VoiceCallEvents />
            </div>
          )}
          {isThisChannel && activeShare && (
            <div className="max-w-5xl mx-auto mb-4">
              {shares.length > 1 && (
                <div className="flex gap-2 mb-2 overflow-x-auto">
                  {shares.map((s) => (
                    <button
                      key={s.id}
                      onClick={() => setActiveShareId(s.id)}
                      className={`shrink-0 text-xs px-2.5 py-1 rounded-full flex items-center gap-1 ${s.id === activeShare.id ? "accent-bg text-white" : "bg-secondary text-muted"}`}
                    >
                      <ScreenShare size={12} />
                      {s.name} の画面{s.isLocal ? "（あなた）" : ""}
                    </button>
                  ))}
                </div>
              )}
              <ScreenShareView stream={activeShare.stream} name={activeShare.name} isLocal={activeShare.isLocal} />
            </div>
          )}
          {/* 2026-11-24 日次 #20: 参加前でも誰が通話中か分かるよう、
              参加者一覧をタイルで出す（参加ボタンへの誘導つき）。 */}
          {!isThisChannel && (voiceParticipants?.length || 0) > 0 && (
            <div className="mb-3 text-sm text-muted">
              現在 {voiceParticipants.length}人が参加中です。
            </div>
          )}
          <div className="grid grid-cols-2 md:grid-cols-3 gap-4">
            {isThisChannel && (
              <div className="relative aspect-video bg-tertiary rounded-lg overflow-hidden flex items-center justify-center">
                {videoEnabled ? (
                  <video ref={localVideoRef} autoPlay playsInline muted className="w-full h-full object-cover" />
                ) : (
                  <div
                    className={`w-16 h-16 rounded-full accent-bg flex items-center justify-center text-white text-xl font-bold voice-avatar-in-tile ${myMicLevel > 0 ? "is-speaking" : ""}`}
                    style={speakingRingStyle(myMicLevel)}
                  >
                    {meName?.[0]?.toUpperCase()}
                  </div>
                )}
                <span className="absolute bottom-2 left-2 text-xs bg-black/60 text-white px-2 py-0.5 rounded flex items-center gap-1">
                  {screenSharing && <ScreenShare size={11} />} {meName} (あなた)
                </span>
                {!audioEnabled && <MicOff size={14} className="absolute top-2 right-2 text-red-400" />}
              </div>
            )}
            {isThisChannel && peers.map((p) => (
              <PeerTile key={p.socketId} peer={p} deafened={deafened} canModerate={canKick} serverId={serverId} channelId={channelId} />
            ))}
            {/* 2026-11-24 日次 #20: 未参加時も voice:state の参加者を
                ピアタイルと同じ見た目（アバター＋名前）で出す。
                映像ストリームは無いためアバター表示のみ。 */}
            {!isThisChannel && (voiceParticipants || []).map((p: any) => (
              <div key={p.socketId || p.userId || p.displayName || p.name} className="relative aspect-video bg-tertiary rounded-lg overflow-hidden flex items-center justify-center">
                <div className="w-16 h-16 rounded-full accent-bg flex items-center justify-center text-white text-xl font-bold overflow-hidden">
                  {p.avatarUrl && isAllowedPostImageUrl(p.avatarUrl) ? (
                    <img src={optimizedAvatarUrl(p.avatarUrl, 128)} className="w-full h-full object-cover rounded-full" alt="" />
                  ) : (
                    (p.displayName?.[0] || p.name?.[0] || "?").toUpperCase()
                  )}
                </div>
                <span className="absolute bottom-2 left-2 text-xs bg-black/60 text-white px-2 py-0.5 rounded flex items-center gap-1">
                  {p.screenSharing && <ScreenShare size={11} />} {p.displayName || p.name || "参加者"}
                  {p.screenSharing && <span className="text-emerald-300">画面共有中</span>}
                </span>
                {p.deafened ? (
                  <Headphones size={14} className="absolute top-2 right-2 text-red-400" />
                ) : (
                  p.audio === false && <MicOff size={14} className="absolute top-2 right-2 text-red-400" />
                )}
              </div>
            ))}
          </div>
          {!isThisChannel && (voiceParticipants?.length || 0) === 0 && (
            <div className="text-center text-muted mt-10">
              <Volume2 size={40} className="mx-auto mb-3 opacity-50" />
              まだ誰もボイスチャンネルに参加していません
            </div>
          )}
        </div>

        {isThisChannel && (
          <SoundboardPanel serverId={serverId} channelId={channelId} />
        )}
        <div className="p-4 border-t border-app flex items-center justify-center gap-3">
          {!isThisChannel ? (
            <>
              <button onClick={() => handleJoin(false)} disabled={joining} className="btn flex items-center gap-2 disabled:opacity-50">
                <Headphones size={16} /> 音声のみで参加
              </button>
              <button onClick={() => handleJoin(true)} disabled={joining} className="btn flex items-center gap-2 disabled:opacity-50">
                <Video size={16} /> ビデオ付きで参加
              </button>
            </>
          ) : (
            <>
              <button onClick={toggleAudio} disabled={deafened || pttEnabled} className={`w-11 h-11 rounded-full flex items-center justify-center disabled:opacity-60 ${pttEnabled ? (pttActive ? "bg-emerald-500 text-white" : "bg-red-500 text-white") : (audioEnabled && !deafened ? "bg-secondary" : "bg-red-500 text-white")}`} title={pttEnabled ? "プッシュトゥトーク中（Vキーで話す）" : (audioEnabled && !deafened ? "マイクをミュート" : "ミュート解除")}>
                {pttEnabled ? (pttActive ? <Mic size={18} /> : <MicOff size={18} />) : (audioEnabled && !deafened ? <Mic size={18} /> : <MicOff size={18} />)}
              </button>
              <button onClick={() => void toggleNoiseSuppression()} className={`w-11 h-11 rounded-full flex items-center justify-center ${noiseSuppression ? "bg-secondary" : "bg-tertiary text-muted"}`} title={noiseSuppression ? "ノイズ抑制：オン" : "ノイズ抑制：オフ"}>
                <AudioLines size={18} />
              </button>
              <button onClick={() => setPttEnabled(!pttEnabled)} className={`w-11 h-11 rounded-full flex items-center justify-center ${pttEnabled ? "accent-bg text-white" : "bg-secondary"}`} title="プッシュトゥトーク（Vキーを押している間だけ話す）">
                <Keyboard size={18} />
              </button>
              <button onClick={toggleDeafen} className={`w-11 h-11 rounded-full flex items-center justify-center ${deafened ? "bg-red-500 text-white" : "bg-secondary"}`} title={deafened ? "スピーカーミュートを解除" : "スピーカーをミュート"}>
                <Headphones size={18} className={deafened ? "opacity-70" : ""} />
              </button>
              {/* 2026-12-10 連続スイープ 1341 通話 #9: デバイス選択。 */}
              <CallDeviceSettings onSwitchAudio={switchAudioInput} onSwitchVideo={switchVideoInput} />
              {/* 2026-11-23 0541 #1: ステージの聴衆にはカメラ・画面共有ボタン
                  を出さない (Discord と同じく聴衆は映像を出せない。ボタンを隠す
                  だけでなく useVoiceChannel・サーバー側でもガードしている)。
                  発言者 (stageAudience=false) には従来通り出す。 */}
              {!(channel?.type === "stage" && stageAudience) && (
                <button onClick={toggleVideo} className={`w-11 h-11 rounded-full flex items-center justify-center ${videoEnabled ? "bg-secondary" : "bg-tertiary text-muted"}`}>
                  {videoEnabled ? <Video size={18} /> : <VideoOff size={18} />}
                </button>
              )}
              {!(channel?.type === "stage" && stageAudience) && (
                <button onClick={toggleScreenShare} className={`w-11 h-11 rounded-full flex items-center justify-center ${screenSharing ? "accent-bg text-white" : "bg-secondary"}`} title="画面共有">
                  {screenSharing ? <ScreenShareOff size={18} /> : <ScreenShare size={18} />}
                </button>
              )}
              <button onClick={leave} className="w-11 h-11 rounded-full bg-red-500 text-white flex items-center justify-center hover:bg-red-600">
                <PhoneOff size={18} />
              </button>
            </>
          )}
        </div>
        {isThisChannel && pttEnabled && (
          <div className="px-4 pb-3 -mt-2 text-center text-xs text-muted">プッシュトゥトーク中：Vキーを押している間だけマイクがオンになります</div>
        )}
      </div>

      {showChat && (
        <VoiceChatSidebar
          channelId={channelId} channelName={channelName} channel={channel} serverId={serverId} onClose={() => setShowChat(false)} mutateReadStates={mutateReadStates} blockedUserIds={blockedUserIds} memberPresence={memberPresence} memberActivities={memberActivities}
          members={members} membersTotal={membersTotal} channels={channels} canManageMessages={canManageMessages} canSendMessages={canSendMessages} canBypassSlowmode={canBypassSlowmode} canSpecialMention={canSpecialMention}
          serverRoles={serverRoles} ownerId={ownerId} friendIds={friendIds}
          canKick={canKick} canBan={canBan} canTimeout={canTimeout} canManageRoles={canManageRoles} myTopRolePosition={myTopRolePosition}
          kickMember={kickMember} banMember={banMember} timeoutMember={timeoutMember} clearTimeout={clearTimeoutProp}
          assignRole={assignRole} unassignRole={unassignRole}
        />
      )}
    </section>
  );
}

// Discordのボイスチャンネル画面右側に開く、このチャンネル専用のテキストチャット。
// テキストチャンネルのチャット機能(送信・編集・削除・返信・リアクション・画像添付・メンション)を
// そのまま踏襲しつつ、常設サイドバーとして使えるようピン留め・検索・タイピング表示は省いた軽量版。
function VoiceChatSidebar({
  channelId, channelName, channel, serverId, onClose, members, membersTotal, channels, canManageMessages, canSendMessages, canBypassSlowmode, canSpecialMention, mutateReadStates, blockedUserIds, memberPresence, memberActivities,
  serverRoles, ownerId, friendIds, canKick, canBan, canTimeout, canManageRoles, myTopRolePosition,
  kickMember, banMember, timeoutMember, clearTimeout: clearTimeoutProp, assignRole, unassignRole,
}: any) {
  const { data: session } = useSession();
  const router = useRouter();
  const meId = (session?.user as any)?.id;
  const meName = (session?.user as any)?.name || "";
  // B-49: スレッド作成（ボイス側チャットの右クリックメニューから）。
  const createThreadRef = useRef(false);
  const createThread = async (message: any) => {
    if (createThreadRef.current) return;
    createThreadRef.current = true;
    try {
      const res = await fetch(`/api/servers/${serverId}/channels/${channelId}/threads`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messageId: message.id }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: data.error || "スレッドを作成できませんでした", kind: "discord" } }));
        return;
      }
      router.push(`/servers/${serverId}/channels/${data.id}`);
    } finally {
      createThreadRef.current = false;
    }
  };
  // D4: messages が未取得の間はスケルトンを出す。通信失敗時は
  // SWR の error を見てスケルトンを出しっぱなしにしない。
  const { data: messages, error: messagesLoadError, isValidating: messagesValidating, mutate } = useSWR(`/api/channels/${channelId}/messages`, fetcher, {
    // Socket.IOを即時更新の主経路にし、HTTPは表示中だけ10秒間隔で補完する。
    // GETの30回/分制限に十分な余裕を残し、非表示タブでは再検証しない。
    refreshInterval: 10000,
    refreshWhenHidden: false,
    refreshWhenOffline: false,
    revalidateOnFocus: true,
  });
  const [text, setText] = useState("");
  const [images, setImages] = useState<string[]>([]);
  // D1: 送信前添付（まだアップロードしていないファイル）。送信時にまとめて上げる。
  const [pendingFiles, setPendingFiles] = useState<{ file: File; url: string; name: string; kind: "image" | "video" | "audio" | "file" }[]>([]);
  const composerRef = useRef<MentionInputHandle>(null);
  const stageFiles = (files: File[]) => {
    const room = 4 - images.length - pendingFiles.length;
    // 2026-12-08 日次 #12: 上限を超えた分は無言で捨てない。何件落としたか知らせる。
    if (room <= 0) {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "画像は4枚までです", kind: "discord" } }));
      return;
    }
    if (files.length > room) {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: `画像は4枚までです。${files.length - room}件は追加しませんでした`, kind: "discord" } }));
    }
    const staged = files.slice(0, room).map((file) => ({
      file,
      url: URL.createObjectURL(file),
      name: file.name,
      kind: (file.type.startsWith("image/") ? "image" : file.type.startsWith("video/") ? "video" : file.type.startsWith("audio/") ? "audio" : "file") as "image" | "video" | "audio" | "file",
    }));
    setPendingFiles((prev) => [...prev, ...staged]);
  };
  const removePendingFile = (url: string) => {
    setPendingFiles((prev) => {
      const target = prev.find((p) => p.url === url);
      if (target) URL.revokeObjectURL(target.url);
      return prev.filter((p) => p.url !== url);
    });
  };
  const [showEmoji, setShowEmoji] = useState(false);
  const [showGif, setShowGif] = useState(false);
  const [showSearch, setShowSearch] = useState(false);
  const [showServerSearch, setShowServerSearch] = useState(false);
  // AI-UI修正 第3波 3-3 (2026-11-27, C-U9): 検索対象の2段セグメント。
  // 「サーバー全体」は既存 ServerSearchModal を入力語引き継ぎで開く
  // （検索ロジックの二重実装を避けるため。詳細は報告書参照）。
  const [searchScope, setSearchScope] = useState<"channel" | "server">("channel");
  const [showPinned, setShowPinned] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  // チャンネル内検索のデバウンス (ServerSearchModal と同じ 300ms)。
  const [debouncedSearchQuery, setDebouncedSearchQuery] = useState("");
  useEffect(() => {
    const t = window.setTimeout(() => setDebouncedSearchQuery(searchQuery), 300);
    return () => window.clearTimeout(t);
  }, [searchQuery]);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editText, setEditText] = useState("");
  const [replyTo, setReplyTo] = useState<any | null>(null);
  const [typingNames, setTypingNames] = useState<string[]>([]);
  const [messageContextMenu, setMessageContextMenu] = useState<{ x: number; y: number; message: any } | null>(null);
  const [reportMessage, setReportMessage] = useState<any>(null);
  const [forwardMessage, setForwardMessage] = useState<any>(null);
  const [freshMessageId, setFreshMessageId] = useState<string | null>(null);
  const [replyHighlightId, setReplyHighlightId] = useState<string | null>(null);
  const [activeActionsId, setActiveActionsId] = useState<string | null>(null);
  // 新着ピル・自動スクロール用（テキスト側と同じ仕組み）。
  const [newMessageCount, setNewMessageCount] = useState(0);
  const [isNearBottom, setIsNearBottom] = useState(true);
  const isNearBottomRef = useRef(true);
  const bottomRef = useRef<HTMLDivElement>(null);
  const messagesViewportRef = useRef<HTMLDivElement>(null);
  // B-54: 過去メッセージ読み込み（テキスト側と同じ仕組み。SWR の再検証は
  // 最新 50 件だけを返すため、過去分は olderMessages に分離する）。
  const [olderMessages, setOlderMessages] = useState<any[]>([]);
  // 2026-12-08 日次 #5: スローモード残り秒数（コンポーザー表示・送信ボタン無効化用）。
  const slowmodeRemaining = useSlowmodeRemaining(channel, messages, olderMessages, meId, !!canBypassSlowmode);
  const [hasMoreHistory, setHasMoreHistory] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  // ?message=<id> 付きリンクで開いた時のジャンプ（一度だけ）。
  const jumpedToMessageRef = useRef(false);
  const jumpFetchingRef = useRef(false);
  // 2026-12-08 日次 #19: ?message= ジャンプの失敗時刻（ms）。30 秒経てば再試行する。
  const jumpFailedRef = useRef(0);
  // 返信ジャンプの around 取得で見つからなかった id (再取得しない)。
  // 2026-12-08 日次 #19: 返信ジャンプで失敗した id → 失敗時刻。30 秒経てば再試行する。
  const replyJumpFailedRef = useRef<Map<string, number>>(new Map());
  // 2026-11-24 日次 #9: ジャンプ失敗は無言にしない（削除済み返信元が典型）。
  const toastJumpFailed = () => {
    window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "メッセージが見つかりませんでした", kind: "discord" } }));
  };
  const typingTimers = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const lastTypingEmitRef = useRef(0);

  // 「未読にする」で付けた既読抑制（テキスト側と同じ仕組み）。
  const suppressAutoMarkRef = useRef(false);

  // ボイス側チャットで読んでも未読が消えるようにする（D-5）。テキスト側の
  // markChannelRead と同じ POST。こちらは初期既読時刻の prop が無いため、
  // 3秒スロットルで重複送信を抑え、メッセージ到着のたびに呼ぶ。
  const lastMarkedAtRef = useRef(0);
  // 2026-12-15 日次 #15: 取得開始時のチャンネルと現在値を比べ、切替後に
  // 届いた旧チャンネルの応答を捨てるための現在値。
  const channelIdRef = useRef(channelId);
  channelIdRef.current = channelId;
  // 2026-12-15 日次 #18: hasMoreHistory の初回判定済みチャンネル。
  const historyInitialCheckedRef = useRef<string | null>(null);
  // ブロックしたユーザーのメッセージのうち、表示するを選んだもの。
  const [revealedBlockedIds, setRevealedBlockedIds] = useState<Set<string>>(new Set());
  const markChannelRead = () => {
    if (!channelId) return;
    if (suppressAutoMarkRef.current) return;
    const now = Date.now();
    if (now - lastMarkedAtRef.current < 3000) return;
    lastMarkedAtRef.current = now;
    const targetChannelId = channelId;
    // 2026-12-15 日次 #19: 失敗時に巻き戻せるよう更新前の件数を控える。
    let prevCount: number | undefined;
    mutateReadStates?.((prev: any) => {
      if (!prev) return prev;
      prevCount = (prev.channels || []).find((c: any) => c.channelId === targetChannelId)?.count;
      return {
        ...prev,
        channels: (prev.channels || []).map((c: any) =>
          c.channelId === targetChannelId ? { ...c, count: 0 } : c
        ),
      };
    }, { revalidate: false });
    fetch("/api/read-states", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ channelId: targetChannelId }),
    }).then((res) => {
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      mutateReadStates?.();
    }).catch(() => {
      if (channelIdRef.current === targetChannelId) lastMarkedAtRef.current = 0;
      if (prevCount !== undefined) {
        mutateReadStates?.((prev: any) => {
          if (!prev) return prev;
          return {
            ...prev,
            channels: (prev.channels || []).map((c: any) =>
              c.channelId === targetChannelId ? { ...c, count: prevCount } : c
            ),
          };
        }, { revalidate: false });
      }
      mutateReadStates?.();
    });
  };
  useEffect(() => {
    lastMarkedAtRef.current = 0;
    suppressAutoMarkRef.current = false;
    setOlderMessages([]);
    setHasMoreHistory(true);
    setLoadingMore(false);
    jumpedToMessageRef.current = false;
    jumpFetchingRef.current = false;
    jumpFailedRef.current = 0;
    replyJumpFailedRef.current.clear();
    setNewMessageCount(0);
    setIsNearBottom(true);
    isNearBottomRef.current = true;
    // 2026-11-22 日次 #1: ボイス側チャットもテキスト側と同じく、チャンネル
    // 切替時にコンポーザーの下書き・返信先・添付・編集中・検索をリセットする。
    setText("");
    setImages([]);
    setPendingFiles((prev) => {
      prev.forEach((p) => URL.revokeObjectURL(p.url));
      return [];
    });
    setReplyTo(null);
    setEditingId(null);
    setEditText("");
    setShowEmoji(false);
    setShowGif(false);
    setShowSearch(false);
    setSearchQuery("");
  }, [channelId]);
  // 2026-12-15 日次 #18: 初回取得が50件未満なら過去は無い。判定は
  // チャンネルごとの初回だけ (従来は削除で49件になるたび発火し、
  // 再検証で50件に戻っても過去ログが二度と読めなくなっていた)。
  // キャッシュ表示中の再検証完了を待ってから判定する。
  useEffect(() => {
    if (!Array.isArray(messages) || messagesValidating) return;
    if (historyInitialCheckedRef.current === channelId) return;
    historyInitialCheckedRef.current = channelId;
    if (messages.length < 50) setHasMoreHistory(false);
  }, [messages, messagesValidating, channelId]);
  // 2026-12-13 日次 #25: メッセージ数が変わるたび無条件に既読化すると、
  // 過去ログを読んでいる最中の新着や非表示タブでも未読が消えていた。
  // 最下部付近かつ表示中のときだけ既読化する (テキスト側 onNew と同じ)。
  useEffect(() => {
    if (messages?.length && isNearBottomRef.current && document.visibilityState === "visible") markChannelRead();
  }, [channelId, messages?.length]);

  const roleByUserId = new Map<string, any>(
    (members || []).map((m: any) => [m.userId, topColorRole(m.roles) || null])
  );
  const iconRoleByUserId = new Map<string, any>(
    (members || []).map((m: any) => [m.userId, topIconRole(m.roles) || null])
  );
  // 2026-12-07 軽量化C班: 行ごとの members.find (O(メンバー数)) を
  // Map 参照 O(1) にする (TextChannelPanel と同じ)。
  const memberByUserId = new Map<string, any>(
    (members || []).map((m: any) => [m.userId, m])
  );

  // 2026-12-13 連続スイープ 2341 #51: 読込中かどうかを保持し、
  // 読込中に「見つかりませんでした」を出さない (第2コピーも同型)。
  const { data: searchResults, error: searchLoadError, isLoading: searchIsLoading, mutate: mutateSearch } = useSWR(
    showSearch && debouncedSearchQuery.trim() ? `/api/channels/${channelId}/messages?q=${encodeURIComponent(debouncedSearchQuery)}` : null,
    fetcher
  );

  // 2026-12-06 日次 #5: チャンネル内検索のページング（テキスト側と同じ）。
  // API が { results, hasMore } を返すため、先頭ページ＋追加ページをためて
  // 「さらに表示」で辿る。旧形の配列が返ってきた場合も読む。
  const [searchExtra, setSearchExtra] = useState<any[]>([]);
  const [searchExtraHasMore, setSearchExtraHasMore] = useState<boolean | null>(null);
  const [searchLoadingMore, setSearchLoadingMore] = useState(false);
  // 2026-12-08 連続スイープ 0741 #5: 「さらに表示」の世代ガード
  // （テキスト側と同じ。クエリ切替で世代を進め、飛行中の旧クエリ応答は破棄する）。
  const searchLoadMoreSeqRef = useRef(0);
  // 2026-12-13 連続スイープ 0741 #31: サーバー返却の次カーソルを保持する
  // (一致0件の窓でも窓末尾から次窓へ進める。グループ検索と同じ方式)。
  const searchCursorRef = useRef<{ createdAt: string; id: string } | null>(null);
  useEffect(() => {
    setSearchExtra([]);
    setSearchExtraHasMore(null);
    setSearchLoadingMore(false);
    searchLoadMoreSeqRef.current++;
    searchCursorRef.current = null;
  }, [debouncedSearchQuery]);
  const searchFirstPage: any[] = Array.isArray(searchResults) ? searchResults : (searchResults?.results ?? []);
  const searchFirstHasMore = Array.isArray(searchResults) ? searchFirstPage.length >= 50 : !!searchResults?.hasMore;
  const searchHasMore = searchExtraHasMore ?? searchFirstHasMore;
  const searchList = (() => {
    const seen = new Set<string>();
    const out: any[] = [];
    for (const m of [...searchFirstPage, ...searchExtra]) {
      if (!seen.has(m.id)) { seen.add(m.id); out.push(m); }
    }
    return out;
  })();
  // 2026-12-13 日次 #19: リアクション・編集・削除・ピンの差分更新を検索
  // 結果 (1ページ目 SWR + 追加ページ searchExtra) にも適用する。従来は
  // 本体一覧だけ更新され、検索表示が古いまま残っていた。検索応答は
  // 配列形と { results, hasMore } 形の両方があるため形を保って書き換える。
  const applySearchDiff = (fn: (list: any[]) => any[]) => {
    mutateSearch(
      (prev: any) => (Array.isArray(prev) ? fn(prev) : Array.isArray(prev?.results) ? { ...prev, results: fn(prev.results) } : prev),
      { revalidate: false }
    );
    setSearchExtra((prev: any[]) => fn(prev));
  };
  // 2026-12-13 連続スイープ 0741 #31: 追加ページが無い間は1ページ目
  // 応答の次カーソルを保持する。
  useEffect(() => {
    if (searchExtra.length === 0 && searchResults && !Array.isArray(searchResults)) {
      searchCursorRef.current =
        searchResults.nextCursorCreatedAt && searchResults.nextCursorId
          ? { createdAt: searchResults.nextCursorCreatedAt, id: searchResults.nextCursorId }
          : null;
    }
  }, [searchResults, searchExtra.length]);
  const loadMoreSearch = async () => {
    const last = searchCursorRef.current ?? searchList[searchList.length - 1];
    if (searchLoadingMore || !searchHasMore || !last) return;
    // 2026-12-08 連続スイープ 0741 #5: 世代を進め、応答時に世代が
    // 変わっていれば旧クエリへの混入として破棄する。
    const seq = ++searchLoadMoreSeqRef.current;
    setSearchLoadingMore(true);
    try {
      const res = await fetch(`/api/channels/${channelId}/messages?q=${encodeURIComponent(debouncedSearchQuery)}&before=${encodeURIComponent(last.createdAt)}&beforeId=${encodeURIComponent(last.id)}`);
      const page = await res.json().catch(() => ({}));
      if (!res.ok || (page as any)?.error) throw new Error(String((page as any)?.error || "検索に失敗しました"));
      if (seq !== searchLoadMoreSeqRef.current) return;
      const items: any[] = Array.isArray(page) ? page : (page?.results ?? []);
      const hasMore = Array.isArray(page) ? items.length >= 50 : !!page?.hasMore;
      setSearchExtra((prev) => {
        const seen = new Set([...searchFirstPage, ...prev].map((m: any) => m.id));
        return [...prev, ...items.filter((m: any) => !seen.has(m.id))];
      });
      setSearchExtraHasMore(hasMore);
      searchCursorRef.current =
        !Array.isArray(page) && page?.nextCursorCreatedAt && page?.nextCursorId
          ? { createdAt: page.nextCursorCreatedAt, id: page.nextCursorId }
          : null;
    } catch {
      // 失敗時は hasMore を残し、再試行できるようにする。
    } finally {
      // 2026-12-13 連続スイープ 2341 #51: 世代が進んでいたら新しい
      // 追加取得のフラグを消さない (二重取得の競合防止)。
      if (seq === searchLoadMoreSeqRef.current) setSearchLoadingMore(false);
    }
  };

  useEffect(() => {
    if (!messageContextMenu) return;
    const close = () => setMessageContextMenu(null);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
    };
    window.addEventListener("click", close);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("resize", close);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("resize", close);
    };
  }, [messageContextMenu]);


  useEffect(() => {
    const s = getSocket();
    // ソケットは接続断のたびにルーム参加状態を失うため、connectのたびに再参加する。
    // 参加完了後に再取得することで、切断中に取り逃したメッセージも補完する。
    const joinChannel = () => {
      // 接続前のemitはバッファされるため、再接続時の古い購読要求や
      // leave要求との競合を避け、connected後だけ現在のroomへ参加する。
      if (!s.connected) return;
      s.emit("join:channel", channelId, (result?: { ok?: boolean }) => {
        if (result?.ok) mutate();
      });
    };
    s.on("connect", joinChannel);
    joinChannel();
    const onNew = (msg: any) => {
      if (msg.channelId !== channelId) return;
      const wasNearBottom = isNearBottomRef.current;
      mutate((prev: any[] = []) => (prev.some((m) => m.id === msg.id) ? prev : [...prev, msg]), { revalidate: false });
      setFreshMessageId(msg.id);
      const name = msg.user?.displayName;
      if (name && typingTimers.current.has(name)) {
        clearTimeout(typingTimers.current.get(name)!);
        typingTimers.current.delete(name);
      }
      setTypingNames((prev) => (name ? prev.filter((n) => n !== name) : prev));
      const isMyMessage = msg.user?.id === meId;
      if (wasNearBottom || isMyMessage) {
        // D3: Discordと同じく瞬時に追従させる。
        requestAnimationFrame(() => {
          requestAnimationFrame(() => bottomRef.current?.scrollIntoView({ behavior: "auto", block: "end" }));
        });
      } else {
        setNewMessageCount((count) => count + 1);
      }
    };
    // 2026-11-23 RT-P1-10: リアクションは全件再取得せず差分更新する。
    const onReaction = (data: any) => {
      mutate((prev: any[] = []) => applyChannelReaction(prev, data), { revalidate: false });
      setOlderMessages((prev: any[]) => applyChannelReaction(prev, data));
      applySearchDiff((prev) => applyChannelReaction(prev, data));
    };
    // 2026-11-23 RT-P0-1: 他クライアントの編集・削除を局所更新する。
    // PATCH は user / reactions を含まない生行のため既存メッセージへマージする
    // (DM の dm:edited と同じ方式)。ピン留めの切替も同じ channel:edit で届く。
    const onEdited = (msg: any) => {
      if (!msg?.id || msg.channelId !== channelId) return;
      mutate((prev: any[] = []) => (Array.isArray(prev) ? prev.map((m) => (m.id === msg.id ? { ...m, ...msg } : m)) : prev), { revalidate: false });
      setOlderMessages((prev: any[]) => prev.map((m) => (m.id === msg.id ? { ...m, ...msg } : m)));
      applySearchDiff((prev) => prev.map((m) => (m.id === msg.id ? { ...m, ...msg } : m)));
    };
    const onDeleted = ({ id }: any) => {
      if (!id) return;
      mutate((prev: any[] = []) => (Array.isArray(prev) ? prev.filter((m) => m.id !== id) : prev), { revalidate: false });
      setOlderMessages((prev: any[]) => prev.filter((m) => m.id !== id));
      applySearchDiff((prev) => prev.filter((m) => m.id !== id));
    };
    const onTyping = (data: { channelId: string; userId?: string; name: string; active?: boolean }) => {
      if (data.channelId !== channelId || data.userId === meId) return;
      const timers = typingTimers.current;
      if (data.active === false) {
        if (timers.has(data.name)) clearTimeout(timers.get(data.name)!);
        timers.delete(data.name);
        setTypingNames((prev) => prev.filter((n) => n !== data.name));
        return;
      }
      setTypingNames((prev) => (prev.includes(data.name) ? prev : [...prev, data.name]));
      if (timers.has(data.name)) clearTimeout(timers.get(data.name)!);
      timers.set(data.name, setTimeout(() => {
        setTypingNames((prev) => prev.filter((n) => n !== data.name));
        timers.delete(data.name);
      }, 4000));
    };
    s.on("channel:new", onNew);
    s.on("channel:reaction", onReaction);
    s.on("channel:edit", onEdited);
    s.on("channel:delete", onDeleted);
    s.on("channel:typing", onTyping);
    return () => {
      if (s.connected) s.emit("leave:channel", channelId);
      s.off("connect", joinChannel);
      s.off("channel:new", onNew);
      s.off("channel:reaction", onReaction);
      s.off("channel:edit", onEdited);
      s.off("channel:delete", onDeleted);
      s.off("channel:typing", onTyping);
      typingTimers.current.forEach((t) => clearTimeout(t));
      typingTimers.current.clear();
    };
  }, [channelId, mutate, meId]);

  // 初回読み込み時だけ最下部へ（チャンネルを開いた直後のみ）。
  // 履歴を読んでいる最中の新着で飛ばないよう、以後の messages 変化では
  // スクロールしない。新着時のスクロールは onNew の wasNearBottom /
  // isMyMessage 分岐が担う。
  const initialScrolledChannelRef = useRef<string | null>(null);
  useEffect(() => {
    if (showSearch) return;
    if (!messages?.length || initialScrolledChannelRef.current === channelId) return;
    initialScrolledChannelRef.current = channelId;
    // D3: Discordと同じく瞬時に最下部へ（ボイス側チャットには未読先頭の情報が無いため最下部のまま）。
    bottomRef.current?.scrollIntoView({ behavior: "auto" });
  }, [messages, channelId, showSearch]);

  // 最下部付近にいるか追跡する（テキスト側と同じ 96px 判定）。離れている間の
  // 新着はピルにため、最下部に戻ったら既読にしてピルを消す。
  useEffect(() => {
    const viewport = messagesViewportRef.current;
    if (!viewport) return;
    const update = () => {
      const distance = viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight;
      const near = distance < 96;
      isNearBottomRef.current = near;
      setIsNearBottom(near);
      if (near) {
        setNewMessageCount(0);
        if (messages?.length) markChannelRead();
      }
      // D3: 上端までスクロールしたら過去ログを自動で読み込む（Discord）。
      if (viewport.scrollTop < 200 && hasMoreHistory && !loadingMore && !showSearch) {
        void loadMoreHistory();
      }
    };
    update();
    viewport.addEventListener("scroll", update, { passive: true });
    return () => viewport.removeEventListener("scroll", update);
  }, [channelId, messages?.length, showSearch, hasMoreHistory, loadingMore]);

  // D3: グローバルショートカット（GlobalShortcuts）からの指示を受け取る。
  useEffect(() => {
    const onSearchOpen = () => setShowSearch(true);
    const onPinsOpen = () => setShowPinned(true);
    const onEmojiOpen = () => setShowEmoji(true);
    window.addEventListener("app:channel-search-open", onSearchOpen);
    window.addEventListener("app:pins-open", onPinsOpen);
    window.addEventListener("app:emoji-picker-open", onEmojiOpen);
    return () => {
      window.removeEventListener("app:channel-search-open", onSearchOpen);
      window.removeEventListener("app:pins-open", onPinsOpen);
      window.removeEventListener("app:emoji-picker-open", onEmojiOpen);
    };
  }, []);

  // D3: Esc 優先順位スタックへ登録する（モーダル → ピッカー → 検索）。
  useEffect(() => {
    if (!showPinned) return;
    return registerEsc({ id: "pinned-messages", priority: 100, close: () => { setShowPinned(false); return true; } });
  }, [showPinned]);
  useEffect(() => {
    if (!showEmoji) return;
    return registerEsc({ id: "emoji-picker", priority: 60, close: () => { setShowEmoji(false); return true; } });
  }, [showEmoji]);
  useEffect(() => {
    if (!showGif) return;
    return registerEsc({ id: "gif-picker", priority: 60, close: () => { setShowGif(false); return true; } });
  }, [showGif]);
  useEffect(() => {
    if (!showSearch) return;
    return registerEsc({ id: "channel-search", priority: 50, close: () => { setShowSearch(false); setSearchQuery(""); return true; } });
  }, [showSearch]);

  const jumpToLatest = () => {
    setNewMessageCount(0);
    isNearBottomRef.current = true;
    setIsNearBottom(true);
    // D3: Discordと同じく瞬時に移動する。
    bottomRef.current?.scrollIntoView({ behavior: "auto", block: "end" });
  };

  // B-54: さらに古いメッセージを読み込む（テキスト側と同じ）。追加した分だけ
  // スクロール位置を補正して、読んでいた場所が飛ばないようにする。
  // oldest は olderMessages を含むマージ済み一覧の先頭から取る（最新 50 件の
  // 先頭から取ると同じページを繰り返し取得してしまう）。
  const loadMoreHistory = async () => {
    if (!messages?.length || loadingMore || !hasMoreHistory) return;
    // 2026-12-15 日次 #15: 取得中にチャンネルを切り替えたら応答を捨てる。
    const reqChannelId = channelId;
    setLoadingMore(true);
    const viewport = messagesViewportRef.current;
    const prevHeight = viewport?.scrollHeight || 0;
    const prevTop = viewport?.scrollTop || 0;
    try {
      const merged = [
        ...olderMessages,
        ...messages,
      ];
      const oldest = merged[0];
      const older = await fetcher(
        `/api/channels/${reqChannelId}/messages?before=${encodeURIComponent(oldest.createdAt)}&beforeId=${oldest.id}`
      );
      if (channelIdRef.current !== reqChannelId) return;
      if (!Array.isArray(older)) return;
      if (older.length < 50) setHasMoreHistory(false);
      if (older.length === 0) return;
      const prevIds = new Set(merged.map((m: any) => m.id));
      const fresh = older.filter((m: any) => !prevIds.has(m.id));
      if (fresh.length === 0) return;
      setOlderMessages((prev) => [...fresh, ...prev]);
      requestAnimationFrame(() => {
        if (viewport && channelIdRef.current === reqChannelId) viewport.scrollTop = prevTop + (viewport.scrollHeight - prevHeight);
      });
    } finally {
      if (channelIdRef.current === reqChannelId) setLoadingMore(false);
    }
  };

  const jumpToReply = (replyId: string) => {
    const scrollToReply = () => {
      const el = messagesViewportRef.current?.querySelector(`[data-message-id="${replyId}"]`) as HTMLElement | null;
      if (!el) return;
      el.scrollIntoView({ behavior: "smooth", block: "center" });
      setReplyHighlightId(replyId);
      window.setTimeout(() => setReplyHighlightId((current) => current === replyId ? null : current), 1500);
    };
    if (messagesViewportRef.current?.querySelector(`[data-message-id="${replyId}"]`)) { scrollToReply(); return; }
    // 未読込メッセージは ?message= ジャンプと同じ around 取得で読み込んでからスクロールする。
    const replyFailedAt = replyJumpFailedRef.current.get(replyId);
    if (jumpFetchingRef.current || (replyFailedAt !== undefined && Date.now() - replyFailedAt < 30_000)) return;
    jumpFetchingRef.current = true;
    // 2026-12-15 日次 #15: 取得中にチャンネルを切り替えたら応答を捨てる。
    const reqChannelId = channelId;
    void (async () => {
      try {
        const res = await fetch(`/api/channels/${reqChannelId}/messages?around=${encodeURIComponent(replyId)}`);
        if (channelIdRef.current !== reqChannelId) return;
        if (!res.ok) { replyJumpFailedRef.current.set(replyId, Date.now()); toastJumpFailed(); return; }
        const around = await res.json().catch(() => []);
        if (channelIdRef.current !== reqChannelId) return;
        if (!Array.isArray(around) || around.length === 0 || !around.some((m: any) => m.id === replyId)) {
          replyJumpFailedRef.current.set(replyId, Date.now());
          toastJumpFailed();
          return;
        }
        setOlderMessages((prev: any[]) => {
          const seen = new Set<string>();
          const all = [...prev, ...around].filter((m: any) => (seen.has(m.id) ? false : (seen.add(m.id), true)));
          all.sort((a: any, b: any) => {
            const d = new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
            return d !== 0 ? d : (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
          });
          return all;
        });
        replyJumpFailedRef.current.delete(replyId);
        requestAnimationFrame(() => { if (channelIdRef.current === reqChannelId) requestAnimationFrame(scrollToReply); });
      } catch {
        if (channelIdRef.current !== reqChannelId) return;
        replyJumpFailedRef.current.set(replyId, Date.now());
        toastJumpFailed();
      } finally {
        if (channelIdRef.current === reqChannelId) jumpFetchingRef.current = false;
      }
    })();
  };

  // B-54: ?message=<id> 付きリンク（サーバー内検索の結果など）で開いた時、
  // そのメッセージへジャンプする。対象が最新 50 件に無い場合は around で
  // 読み込んでからジャンプする（テキスト側と同じ仕組み）。
  useEffect(() => {
    if (!messages?.length || jumpedToMessageRef.current || (jumpFailedRef.current && Date.now() - jumpFailedRef.current < 30_000)) return;
    let targetId: string | null = null;
    try { targetId = new URLSearchParams(window.location.search).get("message"); } catch {}
    if (!targetId) return;
    const loaded = messages.some((m: any) => m.id === targetId) || olderMessages.some((m: any) => m.id === targetId);
    if (loaded) {
      jumpedToMessageRef.current = true;
      jumpToReply(targetId);
      return;
    }
    if (jumpFetchingRef.current) return;
    jumpFetchingRef.current = true;
    // 2026-12-15 日次 #15: 取得中にチャンネルを切り替えたら応答を捨てる。
    const reqChannelId = channelId;
    void (async () => {
      try {
        const res = await fetch(`/api/channels/${reqChannelId}/messages?around=${encodeURIComponent(targetId)}`);
        if (channelIdRef.current !== reqChannelId) return;
        if (!res.ok) { jumpFailedRef.current = Date.now(); toastJumpFailed(); return; }
        const around = await res.json().catch(() => []);
        if (channelIdRef.current !== reqChannelId) return;
        if (!Array.isArray(around) || around.length === 0 || !around.some((m: any) => m.id === targetId)) {
          jumpFailedRef.current = Date.now();
          toastJumpFailed();
          return;
        }
        setOlderMessages((prev: any[]) => {
          const seen = new Set<string>();
          const all = [...prev, ...around].filter((m: any) => (seen.has(m.id) ? false : (seen.add(m.id), true)));
          all.sort((a: any, b: any) => {
            const d = new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
            return d !== 0 ? d : (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
          });
          return all;
        });
      } catch {
        if (channelIdRef.current !== reqChannelId) return;
        jumpFailedRef.current = Date.now();
        toastJumpFailed();
      } finally {
        if (channelIdRef.current === reqChannelId) jumpFetchingRef.current = false;
      }
    })();
  }, [messages?.length, olderMessages.length, channelId]);

  const handleTextChange = (v: string) => {
    setText(v);
    if (!v.trim()) {
      lastTypingEmitRef.current = 0;
      getSocket().emit("channel:typing", { channelId, active: false });
      return;
    }
    const now = Date.now();
    // 連続入力のたびに送るとソケットが荒れるので、3秒に1回程度に間引く
    if (now - lastTypingEmitRef.current > 3000) {
      lastTypingEmitRef.current = now;
      getSocket().emit("channel:typing", { channelId, active: true });
    }
  };

  const sendingRef = useRef(false);
  // 2026-12-12 連続スイープ 0541 グループ #7: ピン留めの送信中ガード用
  // (グループ画面の pinningRef と同型。メッセージID単位)。
  const pinningRef = useRef<Set<string>>(new Set());
  const [sending, setSending] = useState(false);
  const send = async (opts?: { text?: string; images?: string[]; keepDraft?: boolean }) => {
    // 2026-12-08 日次 #5: スローモード中は送信しない（サーバーの 429 より先に止める）。
    if (slowmodeRemaining > 0) {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: `スローモード中です。あと${slowmodeRemaining}秒待ってください`, kind: "discord" } }));
      return;
    }
    const content = opts?.text ?? text;
    const baseImages = opts?.images ?? images;
    if (!content.trim() && baseImages.length === 0 && pendingFiles.length === 0) return;
    if (sendingRef.current) return;
    sendingRef.current = true;
    setSending(true);
    // 2026-12-13 日次 #13: テキスト側と同じく送信開始時点の下書きを控え、
    // 成功時は現在値が一致する項目だけ消す。
    const draftSnapshot = { text, images, replyTo, pendingFiles };
    // D1: 添付は送信時にまとめてアップロードする（選んだ瞬間には上げない）。
    let finalImages = baseImages;
    if (pendingFiles.length > 0 && !opts?.images) {
      try {
        const { urls, errors, dropped } = await uploadAttachments(pendingFiles.map((p) => p.file), "channels", Math.max(0, 4 - baseImages.length));
        // 2026-12-08 日次 #12: 上限で落とした添付があれば知らせる（upload.ts が返す dropped）。
        if (dropped > 0) {
          window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: `画像は4枚までです。${dropped}件は追加しませんでした`, kind: "discord" } }));
        }
        if (errors.length > 0) {
          window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: errors[0], kind: "discord" } }));
          sendingRef.current = false;
          setSending(false);
          return;
        }
        finalImages = [...baseImages, ...urls];
      } catch {
        window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "添付のアップロードに失敗しました", kind: "discord" } }));
        sendingRef.current = false;
          setSending(false);
        return;
      }
    }
    const finalText = runChatCommand(content) ?? content;
    try {
      const res = await fetch(`/api/channels/${channelId}/messages`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: finalText, images: finalImages, replyToId: replyTo?.id || null }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        const unicodeMatches = finalText.match(/\p{Extended_Pictographic}/gu) || [];
        const customMatches = finalText.match(/:[a-zA-Z0-9_]+:/g) || [];
        [...unicodeMatches, ...customMatches].forEach(recordEmojiUse);
        if (!opts?.keepDraft) {
          // 2026-12-13 日次 #13: 送信中に書き換わった項目は残す。
          setText((prev) => (prev === draftSnapshot.text ? "" : prev));
          setImages((prev) => (prev === draftSnapshot.images ? [] : prev));
          setReplyTo((prev: any) => ((prev?.id ?? null) === (draftSnapshot.replyTo?.id ?? null) ? null : prev));
          setPendingFiles((prev) => {
            const sent = new Set(draftSnapshot.pendingFiles);
            prev.forEach((p) => { if (sent.has(p)) URL.revokeObjectURL(p.url); });
            return prev.filter((p) => !sent.has(p));
          });
        }
        getSocket().emit("channel:typing", { channelId, active: false });
        lastTypingEmitRef.current = 0;
        playUiSound("send");
        const { _notif, ...msg } = data;
        mutate((prev: any[] = []) => (prev.some((m) => m.id === msg.id) ? prev : [...prev, msg]), { revalidate: false });
      } else {
        const msg = (data as any)?.error || "メッセージの送信に失敗しました。もう一度お試しください。";
        window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: msg, kind: "discord" } }));
      }
    } catch {
      // 通信失敗も無言にしない (テキスト側と同じトースト)。
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "メッセージの送信に失敗しました。もう一度お試しください。", kind: "discord" } }));
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  };

  const react = async (messageId: string, emoji: string) => {
    recordEmojiUse(emoji);
    const res = await fetch(`/api/channels/${channelId}/messages/${messageId}/reaction`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ emoji }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok) {
      // 2026-11-23 RT-P1-10: 全件再取得せず、自分のリアクションも差分で即時反映する。
      // サーバーからの channel:reaction エコーも同じ差分更新で、重複しても同じ結果になる。
      const payload = { messageId, emoji, reacted: typeof (data as any)?.reacted === "boolean" ? (data as any).reacted : true, userId: meId };
      mutate((prev: any[] = []) => applyChannelReaction(prev, payload), { revalidate: false });
      setOlderMessages((prev: any[]) => applyChannelReaction(prev, payload));
      applySearchDiff((prev) => applyChannelReaction(prev, payload));
    }
    else {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: (data as any)?.error || "リアクションに失敗しました。", kind: "discord" } }));
    }
  };

  // D1: 絵文字はカーソル位置へそのまま挿入する（Unicode は生文字、
  // カスタム絵文字はピッカー側が渡す :name: のまま）。旧実装は文末追記＋
  // コロン囲みで「:😀:」のまま送られるバグがあった。閉じる処理と
  // フォーカス復帰は EmojiPicker（制御モード）＋ insertAtCursor が行う。
  const insertEmoji = (token: string) => {
    composerRef.current?.insertAtCursor(token);
  };

  // D1: GIF は選んだら即送信する（Discord と同じ）。下書きテキストは残す。
  const addGif = (gif: { url: string; title: string }) => {
    setShowGif(false);
    void send({ text: "", images: [gif.url], keepDraft: true });
  };

  const startEdit = (m: any) => { setEditingId(m.id); setEditText(m.content); };
  const editLastOwnMessage = () => {
    if (text.trim() || images.length > 0 || pendingFiles.length > 0) return;
    // messages は fetcher が {error} を返すことがあるため、非配列は空扱いにする
    // （[...(messages || [])] は非イテラブルで落ちる。テキスト側は mergedMessages 経由で安全）。
    const mine = [...(Array.isArray(messages) ? messages : [])].reverse().find((m: any) => m.user?.id === meId && !m.isSystem);
    if (mine) startEdit(mine);
  };
  const saveEdit = async () => {
    if (!editingId) return;
    try {
      const res = await fetch(`/api/channels/${channelId}/messages/${editingId}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ content: editText }),
      });
      const data = await res.json().catch(() => ({}));
      // 2026-11-23 RT-P0-1: 全件再取得せず、編集結果を局所更新する。
      // サーバーからの channel:edit エコーも同じ置換で、重複しても同じ結果になる。
      if (res.ok) {
        setEditingId(null);
        const updated = data as any;
        if (updated?.id) {
          mutate((prev: any[] = []) => (Array.isArray(prev) ? prev.map((m) => (m.id === updated.id ? { ...m, ...updated } : m)) : prev), { revalidate: false });
          setOlderMessages((prev: any[]) => prev.map((m) => (m.id === updated.id ? { ...m, ...updated } : m)));
          applySearchDiff((prev) => prev.map((m) => (m.id === updated.id ? { ...m, ...updated } : m)));
        } else { mutate(); }
      }
      else {
        window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: (data as any)?.error || "メッセージの編集に失敗しました。", kind: "discord" } }));
      }
    } catch {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "メッセージの編集に失敗しました。", kind: "discord" } }));
    }
  };
  const deleteMessage = async (msgId: string, skipConfirm = false) => {
    if (!skipConfirm && !confirm("このメッセージを削除しますか?")) return;
    try {
      const res = await fetch(`/api/channels/${channelId}/messages/${msgId}`, { method: "DELETE" });
      if (res.ok) {
        mutate((prev: any[] = []) => prev.filter((m) => m.id !== msgId), { revalidate: false });
        setOlderMessages((prev: any[]) => prev.filter((m) => m.id !== msgId));
        applySearchDiff((prev) => prev.filter((m) => m.id !== msgId));
      }
      else {
        const data = await res.json().catch(() => ({}));
        window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: (data as any)?.error || "メッセージの削除に失敗しました。", kind: "discord" } }));
      }
    } catch {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "メッセージの削除に失敗しました。", kind: "discord" } }));
    }
  };
  const copyMessageText = async (message: any) => {
    if (!message?.content?.trim()) return;
    try {
      await navigator.clipboard.writeText(message.content);
    } finally {
      setMessageContextMenu(null);
    }
  };
  const copyAttachmentUrl = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
    } finally {
      setMessageContextMenu(null);
    }
  };
  const copyMessageLink = async (message: any) => {
    try {
      const url = `${window.location.origin}${window.location.pathname}?message=${message.id}`;
      await navigator.clipboard.writeText(url);
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "メッセージリンクをコピーしました", kind: "discord" } }));
    } finally {
      setMessageContextMenu(null);
    }
  };
  const copyMessageId = async (message: any) => {
    try {
      await navigator.clipboard.writeText(message.id);
    } finally {
      setMessageContextMenu(null);
    }
  };
  // メッセージを未読に戻す：そのメッセージの直前まで既読位置を巻き戻す。
  // markChannelRead の自動既読が打ち消さないよう、最下部から離れるまで抑制する。
  const markUnread = async (m: any) => {
    // 2026-12-13 日次 #25: 巻き戻しは対象の1ミリ秒前まで。1秒前だと
    // 直前の別メッセージまで未読に戻っていた。
    const at = new Date(new Date(m.createdAt).getTime() - 1).toISOString();
    suppressAutoMarkRef.current = true;
    try {
      await fetch("/api/read-states", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ channelId, lastReadAt: at }),
      });
    } catch {}
    mutateReadStates?.();
  };
  const togglePin = async (m: any) => {
    if (pinningRef.current.has(m.id)) return;
    pinningRef.current.add(m.id);
    try {
      const res = await fetch(`/api/channels/${channelId}/messages/${m.id}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ pinned: !m.pinned }),
      });
      if (res.ok) {
        // 2026-11-23 RT-P0-1: 全件再取得せず、ピン留め結果を局所更新する
        // (channel:edit エコーも同じ置換)。
        const updated = await res.json().catch(() => null);
        if ((updated as any)?.id) {
          mutate((prev: any[] = []) => (Array.isArray(prev) ? prev.map((m) => (m.id === (updated as any).id ? { ...m, ...updated } : m)) : prev), { revalidate: false });
          setOlderMessages((prev: any[]) => prev.map((m) => (m.id === (updated as any).id ? { ...m, ...updated } : m)));
          applySearchDiff((prev) => prev.map((m) => (m.id === (updated as any).id ? { ...m, ...updated } : m)));
        } else { mutate(); }
      }
      else {
        const data = await res.json().catch(() => ({}));
        window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: (data as any)?.error || "ピン留めの変更に失敗しました。", kind: "discord" } }));
      }
    } catch {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "ピン留めの変更に失敗しました。", kind: "discord" } }));
    } finally {
      pinningRef.current.delete(m.id);
    }
  };
  const beginReply = (m: any) => { setReplyTo(m); setEditingId(null); };

  const authorPopoverProps = {
    meId, ownerId, serverRoles, friendIds, canKick, canBan, canTimeout, canManageRoles, myTopRolePosition,
    kickMember, banMember, timeoutMember, clearTimeout: clearTimeoutProp, assignRole, unassignRole,
    memberPresence, memberActivities,
  };

  // 検索時は検索結果、そのまま。普段は「読み込んだ過去分 + 最新50件」を
  // id 重複なしでつなげる（SWR の再検証で最新分が置き換わっても過去分は残る）。
  // 403 等で {error} が返った場合の表示用（配列以外は一覧にしない）。
  const messagesError = !Array.isArray(messages) && (messages as any)?.error ? String((messages as any).error) : null;
  const mergedMessages = (() => {
    if (!messages) return messages;
    if (!Array.isArray(messages)) return [];
    if (!olderMessages.length) return messages;
    // 2026-12-15 日次 #14: around 取得分が最新50件と重なると、古いコピーが
    // 本来の位置より前に表示され編集・ピン状態も古い方が勝っていた。
    // id 重複は messages (最新) 側を優先し、createdAt→id で全体を並べ直す。
    const byId = new Map<string, any>();
    for (const m of olderMessages) byId.set(m.id, m);
    for (const m of messages) byId.set(m.id, m);
    return [...byId.values()].sort((a: any, b: any) => {
      const d = new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
      return d !== 0 ? d : (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    });
  })();
  const searchError = !Array.isArray(searchResults) && (searchResults as any)?.error ? String((searchResults as any).error) : searchLoadError ? "検索に失敗しました" : null;
  const list = showSearch && debouncedSearchQuery.trim() ? searchList : mergedMessages;
  // 2026-11-24 日次 #10: 検索表示中かどうか（行クリックの挙動を切り替える）。
  const isSearchMode = showSearch && !!debouncedSearchQuery.trim();

  return (
    <aside className="w-[320px] max-w-[80vw] shrink-0 border-l border-app bg-secondary flex flex-col">
      <div className="border-b border-app p-2 md:p-3 flex items-center gap-2">
        <MessageCircle size={16} className="text-muted shrink-0" />
        <div className="font-bold truncate min-w-0 text-sm flex-1">{channelName} — テキストチャット</div>
        <button onClick={() => setShowPinned(true)} className="text-muted hover:text-primary shrink-0" title="ピン留めされたメッセージ" aria-label="ピン留めされたメッセージ">
          <Pin size={15} />
        </button>
        <button onClick={() => { setShowSearch((v) => !v); setSearchScope("channel"); }} className={`shrink-0 hover:text-primary ${showSearch ? "text-primary" : "text-muted"}`} title="検索" aria-label="検索">
          <Search size={15} />
        </button>
        <button onClick={onClose} className="text-muted hover:text-primary shrink-0" title="閉じる" aria-label="テキストチャットを閉じる">
          <X size={16} />
        </button>
      </div>
      {showSearch && (
        <div className="border-b border-app p-2 flex flex-col gap-2">
          <div className="flex items-center rounded-md bg-tertiary p-0.5 self-start" role="tablist" aria-label="検索対象">
            <button type="button" role="tab" aria-selected={searchScope === "channel"} onClick={() => setSearchScope("channel")} className={`px-2 py-1 rounded text-xs ${searchScope === "channel" ? "bg-secondary text-primary font-medium shadow-sm" : "text-muted hover:text-primary"}`}>このチャンネル</button>
            <button type="button" role="tab" aria-selected={searchScope === "server"} onClick={() => { setSearchScope("server"); setShowServerSearch(true); }} className={`px-2 py-1 rounded text-xs ${searchScope === "server" ? "bg-secondary text-primary font-medium shadow-sm" : "text-muted hover:text-primary"}`}>サーバー全体</button>
          </div>
          <div className="flex items-center gap-2">
            <input autoFocus className="input flex-1 min-w-0 text-sm" placeholder={'このチャンネル内を検索（from:名前 / 空白入りは from:"名前 苗字" / has:画像・ボイス / since:日付）'} value={searchQuery} onChange={(e) => setSearchQuery(e.target.value)} />
            <button onClick={() => { setShowSearch(false); setSearchQuery(""); setSearchScope("channel"); }} className="text-muted hover:text-primary"><X size={14} /></button>
          </div>
        </div>
      )}
      {showServerSearch && <ServerSearchModal serverId={serverId} initialQuery={searchQuery} onClose={() => { setShowServerSearch(false); setSearchScope("channel"); }} />}
      <div ref={messagesViewportRef} tabIndex={-1} className="flex-1 overflow-y-auto py-2 chat-message-scroll">
        {showSearch && debouncedSearchQuery.trim() && searchIsLoading && <div className="text-muted text-center text-sm px-3">検索中…</div>}
        {showSearch && debouncedSearchQuery.trim() && !searchIsLoading && !searchError && list?.length === 0 && <div className="text-muted text-center text-sm px-3">「{debouncedSearchQuery}」に一致するメッセージは見つかりませんでした</div>}
        {showSearch && debouncedSearchQuery.trim() && searchError && <div className="text-muted text-center text-sm px-3">{searchError}</div>}
        {!showSearch && messages?.length > 0 && hasMoreHistory && (
          <button type="button" className="load-more-history" onClick={loadMoreHistory} disabled={loadingMore}>
            {loadingMore ? "読み込み中…" : "さらに古いメッセージを読み込む"}
          </button>
        )}
        
        {!showSearch && messagesError && (
          <div className="px-3 py-6 text-center text-sm text-muted">{messagesError}</div>
        )}
        {!showSearch && !messagesError && list?.length === 0 && <ChannelWelcome channel={channel} />}
        {/* D4: チャンネル切替時のスケルトン（messages 未取得の間だけ表示） */}
        {!showSearch && !messagesError && !messages && !messagesLoadError && <ChannelMessageSkeleton />}
        {!showSearch && messagesLoadError && (
          <div className="px-3 py-6 text-center text-sm text-muted">メッセージを読み込めませんでした。通信状態を確認して再度お試しください。</div>
        )}
        {list?.map((m: any, idx: number) => {
          const reactions = aggregateReactions(m.reactions, meId);
          const isMine = m.user.id === meId;
          // Webhook からの投稿（B-43）。表示名・アイコンは Webhook のものを使う。
          const isWebhook = !!m.webhookId;
          const authorName = m.webhookName || m.user.displayName;
          const authorAvatarUrl = m.webhookAvatarUrl || m.user.avatarUrl;
          const authorKey = m.webhookId || m.user.id;
          const isEditing = editingId === m.id;
          const prevMsg = !(showSearch && searchQuery.trim()) ? list[idx - 1] : null;
          // D3: グルーピング条件を Discord と同じにする（7分以内・返信付きは不参加・日付またぎで分断）。
          const grouped = !!prevMsg && (prevMsg.webhookId || prevMsg.user.id) === authorKey &&
            !m.replyTo &&
            isSameDay(prevMsg.createdAt, m.createdAt) &&
            new Date(m.createdAt).getTime() - new Date(prevMsg.createdAt).getTime() < 7 * 60 * 1000;
          // ブロックしたユーザーのメッセージは内容を隠し、折りたたみ表示にする（Discord と同じ）。
          const isBlockedMsg = blockedUserIds?.has(m.user.id) && !revealedBlockedIds.has(m.id);
          const replyAuthorId = m.replyTo?.user?.id || m.replyTo?.sender?.id;
          const isBlockedReply = !!replyAuthorId && blockedUserIds?.has(replyAuthorId) && !revealedBlockedIds.has(m.replyTo.id);
          if (isBlockedMsg) {
            return (
              <div key={m.id} className="flex items-center gap-2 px-2 py-1 text-xs text-muted">
                <Ban size={13} /> ブロックしたユーザーのメッセージ
                <button type="button" onClick={() => setRevealedBlockedIds((prev) => new Set(prev).add(m.id))} className="underline hover:text-primary">表示する</button>
              </div>
            );
          }
          return (
            <div
              key={m.id}
              data-message-id={m.id}
              className={`message-row flex gap-2 px-2 group ${grouped ? "grouped mt-0" : "mt-1"} ${m.id === freshMessageId ? "msg-pop-in" : ""} ${activeActionsId === m.id ? "actions-tapped" : ""} ${isSearchMode ? "cursor-pointer" : ""}`}
              onAnimationEnd={() => { if (m.id === freshMessageId) setFreshMessageId(null); }}
              onClick={(e) => {
                // 2026-11-24 日次 #10: 検索表示中の行クリックは検索を閉じて
                // 文脈へジャンプする（既存の jumpToReply を流用）。
                // ボタン類（返信参照・プロフィール・操作バー）は stopPropagation
                // 済みか button 要素のため、ここには届かない。
                if (isSearchMode) {
                  if ((e.target as HTMLElement).closest("button, a, input, textarea, select")) return;
                  setShowSearch(false);
                  setSearchQuery("");
                  window.setTimeout(() => jumpToReply(m.id), 50);
                  return;
                }
                if (typeof window !== "undefined" && window.matchMedia("(hover: none)").matches) {
                  setActiveActionsId((prev) => (prev === m.id ? null : m.id));
                }
              }}
              onContextMenu={(e) => {
                e.preventDefault();
                setMessageContextMenu({ x: e.clientX, y: e.clientY, message: m });
              }}
            >
              {grouped && !m.isSystem && <span className="message-timestamp-hover absolute left-2 top-0 pointer-events-none" title={new Date(m.createdAt).toLocaleString("ja-JP")}>{formatShortTime(new Date(m.createdAt))}</span>}
              {m.isSystem ? (
                <div className="w-7 shrink-0" aria-hidden />
              ) : grouped ? (
                <div className="w-7 shrink-0" aria-hidden />
              ) : isWebhook ? (
                <Avatar src={authorAvatarUrl} name={authorName} size={28} decoration={m.user.avatarDecoration} />
              ) : (
                <MessageAuthorPopover user={m.user} member={memberByUserId.get(m.user.id)} colorRole={roleByUserId.get(m.user.id)} {...authorPopoverProps}>
                  <Avatar src={authorAvatarUrl} name={authorName} size={28} decoration={m.user.avatarDecoration} />
                </MessageAuthorPopover>
              )}
              <div className="flex-1 min-w-0">
                {!grouped && !m.isSystem && (
                  <div className="flex items-baseline gap-1.5 flex-wrap">
                    {isWebhook ? (
                      <span className="font-medium inline-flex items-center gap-1 text-sm">
                        {authorName}
                        <span className="text-[11px] font-bold bg-[#5865f2] text-white rounded px-1 py-px leading-none">BOT</span>
                      </span>
                    ) : (
                    <MessageAuthorPopover user={m.user} member={memberByUserId.get(m.user.id)} colorRole={roleByUserId.get(m.user.id)} {...authorPopoverProps}>
                      <span className={`${isGradientRole(roleByUserId.get(m.user.id)) ? "role-gradient-text" : ""} font-medium hover:underline cursor-pointer inline-flex items-center gap-1 text-sm`}
                        style={getRoleTextStyle(roleByUserId.get(m.user.id))}>
                        {authorName}
                        {m.user?.isBot && <span className="text-[11px] font-bold bg-[#5865f2] text-white rounded px-1 py-px leading-none">BOT</span>}
                        <RoleIcon role={iconRoleByUserId.get(m.user.id)} size={13} />
                      </span>
                    </MessageAuthorPopover>
                    )}

                    {m.pinned && <Pin size={10} className="text-muted" />}
                  </div>
                )}
                {grouped && m.pinned && (
                  <div className="flex items-baseline gap-1.5">
                    {m.pinned && <Pin size={10} className="text-muted" />}
                  </div>
                )}
                {m.replyTo && (isBlockedReply ? (
                  <div className="text-xs text-muted">ブロックしたユーザーのメッセージへの返信</div>
                ) : (
                  <ReplyReference message={m.replyTo} mine={isMine} onClick={() => jumpToReply(m.replyTo.id)} />
                ))}
                {m.forwardedFrom && (
                  <div className="text-xs text-muted flex items-center gap-1 mb-0.5">
                    <Forward size={12} /> 転送：{m.forwardedFrom.channel?.name ? `#${m.forwardedFrom.channel.name}` : ""} の {m.forwardedFrom.user?.displayName || m.forwardedFrom.user?.username || "ユーザー"} のメッセージ
                  </div>
                )}
                {isEditing ? (
                  <div className="flex gap-1.5 mt-1">
                    <textarea className="input flex-1 text-sm" rows={Math.min(8, Math.max(1, editText.split("\n").length))} value={editText} onChange={(e) => setEditText(e.target.value)}
                      onKeyDown={(e) => { if (e.nativeEvent.isComposing) return; if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); saveEdit(); } if (e.key === "Escape") setEditingId(null); }} autoFocus data-editing-message />
                    <button className="btn text-xs" onClick={saveEdit}>保存</button>
                    <button className="btn-ghost text-xs" onClick={() => setEditingId(null)}>キャンセル</button>
                  </div>
                ) : (
                  <div className="message-content break-words text-sm pr-8">
                    {/* 伝言ゲームの目印 【game:<id>】は表示から取り除く (ボタンはテキストチャンネル側だけに出す)。 */}
                    <MentionText content={m.isSystem ? stripGameMarker(m.content) : m.content} allowSpecialMentions edited={!!m.editedAt} />
                  </div>
                )}
                <AttachmentGrid urls={m.images} maxSize={280} />
                <ReactionBar reactions={reactions} onToggle={(emoji) => react(m.id, emoji)} showAddButton={false} />
                {!isEditing && !m.isSystem && (
                  <div className="message-actions-bar" role="toolbar" aria-label="メッセージの操作" onClick={(e) => e.stopPropagation()}>
                    {/* N-11 (C班 2026-11-24): ツールバー直置きのクイックリアクション行（本家と同じく1タップで反応）。 */}
                    {(["👍", "❤️", "😂"] as const).map((emoji) => (
                      <Tooltip key={emoji} label={`${emoji}でリアクション`} side="top"><button onClick={() => react(m.id, emoji)} className="message-action-btn text-base leading-none" aria-label={`${emoji}でリアクション`}>{emoji}</button></Tooltip>
                    ))}
                    <span className="message-actions-divider" aria-hidden />
                    <span className="message-action-emoji-picker" onClick={(e) => e.stopPropagation()}>
                      <EmojiPicker align="right" onSelect={(emoji) => react(m.id, emoji)} />
                    </span>
                    <Tooltip label="返信" side="top"><button onClick={() => beginReply(m)} className="message-action-btn" aria-label="返信"><CornerUpLeft size={14} /></button></Tooltip>
                    {isMine && <Tooltip label="編集" side="top"><button onClick={() => startEdit(m)} className="message-action-btn" aria-label="編集"><Pencil size={14} /></button></Tooltip>}
                    <Tooltip label="その他" side="top"><button onClick={(e) => { e.stopPropagation(); setMessageContextMenu({ x: e.clientX, y: e.clientY, message: m }); }} className="message-action-btn" aria-label="その他の操作"><MoreVertical size={14} /></button></Tooltip>
                  </div>
                )}
              </div>
            </div>
          );
        })}
        {/* 2026-12-06 日次 #5: 検索結果が 50 件で打ち切られないよう、続きが
            あれば「さらに表示」で古い一致へ辿る（サーバー横断検索と同型）。 */}
        {isSearchMode && searchHasMore && (
          <button type="button" className="load-more-history" onClick={() => void loadMoreSearch()} disabled={searchLoadingMore}>
            {searchLoadingMore ? "読み込み中…" : "さらに表示"}
          </button>
        )}
        <div ref={bottomRef} />
        {newMessageCount > 0 && !isNearBottom && (
          <button type="button" className="new-message-jump new-message-jump-latest" onClick={jumpToLatest}>
            <span className="new-message-jump-dot" />
            {newMessageCount}件の新着メッセージ
            <ChevronDown size={16} />
          </button>
        )}
      </div>
      {messageContextMenu && (
        <>
          <button type="button" className="fixed inset-0 z-40 cursor-default" aria-label="メッセージメニューを閉じる" />
          <div
            className="fixed z-50 min-w-[220px] overflow-hidden rounded border border-app bg-secondary text-muted shadow-2xl py-1"
            style={{
              left: Math.max(12, Math.min(messageContextMenu.x, typeof window !== "undefined" ? window.innerWidth - 232 : messageContextMenu.x)),
              top: Math.max(12, Math.min(messageContextMenu.y, typeof window !== "undefined" ? window.innerHeight - 400 : messageContextMenu.y)),
            }}
            onClick={(e) => e.stopPropagation()}
          >
            {/* クイックリアクション */}
            <div className="flex items-center gap-1 px-2 py-1.5">
              {(["👍", "❤️", "😂", "😮", "😢", "🙏"] as const).map((emoji) => (
                <button
                  key={emoji}
                  type="button"
                  onClick={() => { react(messageContextMenu.message.id, emoji); setMessageContextMenu(null); }}
                  className="flex-1 rounded-md py-1 text-base leading-none hover:bg-[#5865f2]"
                  title={`${emoji}でリアクション`}
                >
                  {emoji}
                </button>
              ))}
            </div>
            <div className="mx-3 my-1 border-t border-app" />
            <button
              type="button"
              onClick={() => { beginReply(messageContextMenu.message); setMessageContextMenu(null); }}
              className="w-full flex items-center gap-2 px-3 py-2 text-sm text-left hover:bg-[#5865f2] hover:text-white"
            >
              <CornerUpLeft size={14} /> 返信する
            </button>
            <button
              type="button"
              onClick={() => { setForwardMessage(messageContextMenu.message); setMessageContextMenu(null); }}
              className="w-full flex items-center gap-2 px-3 py-2 text-sm text-left hover:bg-[#5865f2] hover:text-white"
            >
              <Forward size={14} /> 転送する
            </button>
            {!messageContextMenu.message.isSystem && (
              <button
                type="button"
                onClick={() => { const msg = messageContextMenu.message; setMessageContextMenu(null); void createThread(msg); }}
                className="w-full flex items-center gap-2 px-3 py-2 text-sm text-left hover:bg-[#5865f2] hover:text-white"
              >
                <MessagesSquare size={14} /> スレッドを作成
              </button>
            )}
            {messageContextMenu.message.user?.id === meId && (
              <button
                type="button"
                onClick={() => { startEdit(messageContextMenu.message); setMessageContextMenu(null); }}
                className="w-full flex items-center gap-2 px-3 py-2 text-sm text-left hover:bg-[#5865f2] hover:text-white"
              >
                <Pencil size={14} /> メッセージを編集
              </button>
            )}
            <button
              type="button"
              onClick={() => { togglePin(messageContextMenu.message); setMessageContextMenu(null); }}
              className="w-full flex items-center gap-2 px-3 py-2 text-sm text-left hover:bg-[#5865f2] hover:text-white"
            >
              <Pin size={14} /> {messageContextMenu.message.pinned ? "ピン留めを外す" : "ピン留めする"}
            </button>
            <button
              type="button"
              onClick={() => { markUnread(messageContextMenu.message); setMessageContextMenu(null); }}
              className="w-full flex items-center gap-2 px-3 py-2 text-sm text-left hover:bg-[#5865f2] hover:text-white"
            >
              <Mail size={14} /> 未読にする
            </button>
            <div className="mx-3 my-1 border-t border-app" />
            <button
              type="button"
              onClick={() => copyMessageLink(messageContextMenu.message)}
              className="w-full flex items-center gap-2 px-3 py-2 text-sm text-left hover:bg-[#5865f2] hover:text-white"
            >
              <Link2 size={14} /> メッセージリンクをコピー
            </button>
            <button
              type="button"
              onClick={() => copyMessageId(messageContextMenu.message)}
              className="w-full flex items-center gap-2 px-3 py-2 text-sm text-left hover:bg-[#5865f2] hover:text-white"
            >
              <Hash size={14} /> メッセージIDをコピー
            </button>
            {messageContextMenu.message.content?.trim() && (
              <button
                type="button"
                onClick={() => copyMessageText(messageContextMenu.message)}
                className="w-full flex items-center gap-2 px-3 py-2 text-sm text-left hover:bg-[#5865f2] hover:text-white"
              >
                <Copy size={14} /> メッセージをコピー
              </button>
            )}
            {(messageContextMenu.message.images || []).map((url: string, index: number) => (
              <button
                key={`${url}-${index}`}
                type="button"
                onClick={() => copyAttachmentUrl(url)}
                className="w-full flex items-center gap-2 px-3 py-2 text-sm text-left hover:bg-[#5865f2] hover:text-white"
              >
                <ExternalLink size={14} /> 添付リンクをコピー{(messageContextMenu.message.images || []).length > 1 ? ` ${index + 1}` : ""}
              </button>
            ))}
            {(messageContextMenu.message.user?.id === meId || canManageMessages) && (
              <>
                <div className="mx-3 my-1 border-t border-app" />
                <button
                  type="button"
                  onClick={() => { setMessageContextMenu(null); deleteMessage(messageContextMenu.message.id); }}
                  className="w-full flex items-center gap-2 px-3 py-2 text-sm text-left text-[#f23f43] hover:bg-[#f23f43] hover:text-white"
                >
                  <Trash2 size={14} /> メッセージを削除
                </button>
              </>
            )}
            <button
              type="button"
              onClick={() => { setReportMessage(messageContextMenu.message); setMessageContextMenu(null); }}
              className="w-full flex items-center gap-2 px-3 py-2 text-sm text-left hover:bg-[#5865f2] hover:text-white"
            >
              <Flag size={14} /> 通報する
            </button>
          </div>
        </>
      )}
      {reportMessage && <ReportModal targetType="channel_message" targetId={reportMessage.id} targetLabel={`${reportMessage.user?.displayName || reportMessage.user?.username || "メッセージ"}のメッセージ`} onClose={() => setReportMessage(null)} />}
      {forwardMessage && <ForwardMessageModal serverId={serverId} message={forwardMessage} onClose={() => setForwardMessage(null)} />}
      <div className="typing-strip" aria-live="polite">
        {typingNames.length > 0 && (
          <span className="typing-strip-pill">
            <span className="typing-strip-dots">
              <span /><span /><span />
            </span>
            <span>{formatTypingLabel(typingNames)}</span>
          </span>
        )}
      </div>
      {canSendMessages === false ? (
        <div className="border-t border-app p-4 text-center text-sm text-muted">このチャンネルではメッセージを送信できません</div>
      ) : (
      <div className="chat-composer relative mobile-composer-shell channel-composer">
        {(slowmodeRemaining > 0 || text.trim().length > 0) && (
          <div className="flex items-center justify-between px-3 pt-1.5 text-[11px] text-muted">
            <span>{slowmodeRemaining > 0 ? `スローモード中です。あと${slowmodeRemaining}秒待ってください` : ""}</span>
            <span>{text.trim().length > 0 ? `${text.trim().length} / 2000` : ""}</span>
          </div>
        )}
        {showEmoji && <EmojiPicker open={showEmoji} onClose={() => setShowEmoji(false)} onSelect={insertEmoji} />}
        {showGif && <GifPicker onSelect={addGif} onClose={() => setShowGif(false)} />}
        {replyTo && (
          <div className="chat-composer-reply">
            <ReplyComposerBanner message={replyTo} onClear={() => setReplyTo(null)} />
          </div>
        )}
        {(images.length > 0 || pendingFiles.length > 0) && (
          <div className="chat-composer-attachments">
            <ImageUploadButton images={images} setImages={setImages} folder="channels" deferUpload onFilesSelected={stageFiles} />
              {pendingFiles.length > 0 && (
                <div className="flex gap-2 mt-2 flex-wrap">
                  {pendingFiles.map((p) => (
                    <div key={p.url} className="relative w-20 h-20">
                      {p.kind === "image" && <img src={p.url} className="w-full h-full object-cover rounded-lg" alt="" />}
                      {p.kind === "video" && <video src={p.url} className="w-full h-full object-cover rounded-lg bg-black" muted />}
                      {p.kind === "audio" && (
                        <div className="w-full h-full rounded-lg border border-app bg-tertiary/50 flex flex-col items-center justify-center gap-1 px-1">
                          <Mic size={18} />
                          <span className="text-[11px] text-muted truncate w-full text-center">{p.name}</span>
                        </div>
                      )}
                      {p.kind === "file" && (
                        <div className="w-full h-full rounded-lg border border-app bg-tertiary/50 flex flex-col items-center justify-center gap-1 px-1">
                          <FileText size={18} />
                          <span className="text-[11px] text-muted truncate w-full text-center">{p.name}</span>
                        </div>
                      )}
                      <button type="button" onClick={() => removePendingFile(p.url)}
                        className="absolute -top-1.5 -right-1.5 bg-red-500 rounded-full p-0.5 text-white">
                        <X size={12} />
                      </button>
                    </div>
                  ))}
                </div>
              )}
          </div>
        )}
        {/* 2026-12-12 日次 #2 (通知班): @everyone/@here 入力時に到達人数を送信前に警告する。
            @everyone は権限チェック済みの全体送信で上限なしのため、誤爆防止の表示。 */}
        {canSpecialMention && /(^|[^a-z0-9_])@everyone(?![a-z0-9_])/i.test(text) && (
          <div className="text-xs text-muted px-1 pb-1">全体メンション：このサーバーのメンバー {(membersTotal || members.length)} 人全員に通知が届きます（このチャンネルを見られるメンバーのみ）。</div>
        )}
        {canSpecialMention && !/(^|[^a-z0-9_])@everyone(?![a-z0-9_])/i.test(text) && /(^|[^a-z0-9_])@here(?![a-z0-9_])/i.test(text) && (
          <div className="text-xs text-muted px-1 pb-1">全体メンション：オンライン中のメンバー全員に通知が届きます。</div>
        )}
        <div className="chat-composer-row">
          {images.length === 0 && <ImageUploadButton images={images} setImages={setImages} folder="channels" deferUpload onFilesSelected={stageFiles} />}
          <MentionInput
            ref={composerRef}
            className="chat-composer-input"
            placeholder={`${channelName} にメッセージを送信`}
            value={text}
            onChange={handleTextChange}
            onSubmit={send}
            allowSpecialMentions={canSpecialMention}
            maxLength={2000}
            mobileEnterCreatesNewLine
            multiline
            onFiles={stageFiles}
            serverMembers={members}
            serverRoles={serverRoles}
            channels={channels}
            onArrowUp={editLastOwnMessage}
          />
          <button onClick={() => setShowEmoji((v) => !v)} className="chat-composer-icon-btn" title="絵文字" aria-label="絵文字">
            <Smile size={18} />
          </button>
          <button onClick={() => setShowGif((v) => !v)} className="chat-composer-icon-btn" title="GIF" aria-label="GIF">
            <span className="text-[11px] font-extrabold leading-none">GIF</span>
          </button>
          <VoiceMessageRecorder folder="channels" disabled={images.length + pendingFiles.length >= 4} onRecorded={(url) => setImages((current) => [...current, url].slice(0, 4))} />
                    <button className="chat-composer-send shrink-0" onClick={() => send()} disabled={(!text.trim() && images.length === 0 && pendingFiles.length === 0) || sending || slowmodeRemaining > 0} aria-label="送信"><Send size={14} /></button>
        </div>
      </div>
      )}
      {showPinned && <PinnedMessagesModal channelId={channelId} onClose={() => setShowPinned(false)} onJump={(id) => { setShowPinned(false); jumpToReply(id); }} onUnpin={(m) => togglePin(m)} />}
    </aside>
  );
}

function PeerTile({ peer, deafened, canModerate, serverId, channelId }: { peer: any; deafened?: boolean; canModerate?: boolean; serverId?: string; channelId?: string }) {
  // 2026-12-16 日次 #21: モデレーターのサーバーミュート・切断。
  const moderateVoice = async (action: "mute" | "disconnect") => {
    if (!serverId || !channelId) return;
    if (action === "disconnect" && !window.confirm(`${peer.displayName || peer.name} をボイスチャンネルから切断しますか？`)) return;
    const res = await fetch(`/api/servers/${serverId}/channels/${channelId}/voice-moderation`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ userId: peer.userId, action }),
    }).catch(() => null);
    if (!res?.ok) {
      const data = await res?.json().catch(() => null);
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: data?.error || "操作に失敗しました", kind: "discord" } }));
    }
  };
  const videoRef = useRef<HTMLVideoElement>(null);
  const [volume, setVolume] = usePeerVolume(peer.userId);
  // B-38 修正: これまで videoRef にストリームが一度も繋がれておらず、
  // 相手の映像も音声も再生されていなかった。srcObject を繋ぐ。
  useEffect(() => {
    if (videoRef.current) videoRef.current.srcObject = peer.stream || null;
  }, [peer.stream]);
  useEffect(() => {
    if (videoRef.current) videoRef.current.volume = Math.min(1, volume);
  }, [volume, peer.stream]);
  const level = Math.min(1, Math.max(0, peer.speakingLevel || 0));
  // 画面共有中の相手の映像トラックは「共有画面」になっているため、
  // カメラタイルに映してはいけない。共有画面は専用エリア (ScreenShareView) に
  // 映すので、タイルはアバター表示にする。video 要素はマウントしたまま
  // （外すと音声トラックも止まるため）。
  const showVideo = peer.video && !peer.screenSharing && peer.stream;
  const ringAlpha = level > 0 ? Math.min(0.95, 0.45 + level * 1.4) : 0;
  const ringThickness = 2 + level * 3;
  return (
    <div
      className="group relative aspect-video bg-tertiary rounded-lg overflow-hidden flex items-center justify-center animate-fade-up"
      // D5: カメラON時はタイル枠自体を光らせる（Discordはビデオタイル枠が緑になる）。
      // カメラOFF時（アバター表示）は従来通りアバターのリングだけ。
      style={showVideo && level > 0 ? speakingRingStyle(level) : undefined}
    >
      {/* 音声のみの相手でも音が聞こえるよう、video要素は常にマウントしたまま
          見た目だけ切り替える(video非表示時にDOMごと外すと音声トラックも止まってしまうため)
          2026-12-07 blitz I班 #2: 音声は常駐層（VoiceResidentAudio）が唯一の
          再生口のため、タイル側の <video> は常に muted にする（二重再生防止）。
          デフンも常駐側の muted で行う。 */}
      <video
        ref={videoRef}
        autoPlay
        playsInline
        muted
        className="w-full h-full object-cover"
        style={{ display: showVideo ? "block" : "none" }}
      />
      {!showVideo && (
        <div
          className={`w-16 h-16 rounded-full accent-bg flex items-center justify-center text-white text-xl font-bold relative voice-avatar-in-tile ${level > 0 ? "is-speaking" : ""}`}
          style={level > 0 ? ({
            "--speaking-level": level,
            boxShadow: `0 0 0 ${ringThickness}px rgba(35,165,90,${ringAlpha}), 0 0 ${12 + level * 22}px rgba(35,165,90,${ringAlpha * 0.6})`,
          } as React.CSSProperties) : undefined}
        >
          {peer.avatarUrl && isAllowedPostImageUrl(peer.avatarUrl) ? (
            <img src={optimizedAvatarUrl(peer.avatarUrl, 128)} className="w-full h-full object-cover rounded-full" alt="" />
          ) : (
            (peer.displayName?.[0] || peer.name?.[0] || "?").toUpperCase()
          )}
        </div>
      )}
      <span className="absolute bottom-2 left-2 text-xs bg-black/60 text-white px-2 py-0.5 rounded flex items-center gap-1">
        {peer.screenSharing && <ScreenShare size={11} />} {peer.displayName || peer.name}
        {peer.screenSharing && <span className="text-emerald-300">画面共有中</span>}
        {level > 0 && <span className="ml-1 inline-block w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" aria-label="発言中" />}
      </span>
      {/* D5: デフン中は赤ヘッドホン（ミュートの赤マイクより優先） */}
      {peer.deafened ? (
        <Headphones size={14} className="absolute top-2 right-2 text-red-400" />
      ) : (
        peer.audio === false && <MicOff size={14} className="absolute top-2 right-2 text-red-400" />
      )}
      <div className="absolute bottom-2 right-2 flex items-center gap-1 bg-black/60 rounded px-1.5 py-1 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity" onClick={(e) => e.stopPropagation()}>
        <Volume2 size={12} className="text-white shrink-0" />
        <input type="range" min={0} max={200} step={10} value={Math.round(volume * 100)} onChange={(e) => setVolume(Number(e.target.value) / 100)} className="w-20 accent-emerald-500" aria-label={`${peer.displayName || peer.name} の音量`} />
        {canModerate && (
          <>
            <button type="button" onClick={() => void moderateVoice("mute")} className="text-white hover:text-red-300 shrink-0" title="サーバーミュート" aria-label={`${peer.displayName || peer.name} をサーバーミュート`}><MicOff size={13} /></button>
            <button type="button" onClick={() => void moderateVoice("disconnect")} className="text-white hover:text-red-300 shrink-0" title="切断" aria-label={`${peer.displayName || peer.name} を切断`}><PhoneOff size={13} /></button>
          </>
        )}
      </div>
    </div>
  );
}
