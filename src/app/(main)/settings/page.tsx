"use client";
import { swrRequestUrl } from "@/lib/swrUrl";
import { Suspense, useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import useSWR from "swr";
import { useSession } from "next-auth/react";
import Link from "next/link";
import { MessageSquare, Rss, LayoutGrid, Monitor, Smartphone, LogOut, Lock, LockKeyhole, ImageIcon, Eye, EyeOff, Upload, AtSign, BellRing, UserPlus, Trash2, Activity } from "lucide-react";
import { compressImage } from "@/lib/upload";
import UserBadge from "@/components/UserBadge";
import MutedWordsManager from "@/components/MutedWordsManager";
import NotificationPermissionSettings from "@/components/NotificationPermissionSettings";
import PostTrashTab from "@/components/PostTrashTab";
import CallDeviceSettings from "@/components/CallDeviceSettings";
import SupportForm from "@/components/SupportForm";
import VerificationRequestCard from "@/components/VerificationRequestCard";
import ProfileBadgeShelf from "@/components/ProfileBadgeShelf";
import { BADGE_ICONS } from "@/components/badgeIcons";
import { getIllitBgmEnabled, setIllitBgmEnabled, getIllitBgmSong, setIllitBgmSong, notifyIllitBgmChanged, getIllitBgmVolume, setIllitBgmVolume, type IllitSongId } from "@/lib/illitBgm";
import { MUSIC_ARTISTS, getMusicSongsByArtist, isMusicSongPlayable, playableMusicSongs, type MusicArtistId } from "@/lib/musicLibrary";
import { jacketStyle, CoverImage } from "@/components/SongCover";
import { AVATAR_DECORATION_IDS, AVATAR_DECORATION_LABELS, BADGE_META, EQUIPPABLE_BADGE_IDS, MAX_EQUIPPED_BADGES } from "@/lib/badges";
import { SavedAccount, readSavedAccounts, removeSavedAccount, renameSavedAccount, saveAccount, activateSavedAccount, ensureSwitchToken, ensureSwitchTokenDetailed, switchAccountWithPassword, getSwitchTokenStatus, reissueSwitchTokenAfterCredentialChange } from "@/lib/savedAccounts";
import Avatar from "@/components/Avatar";
import { isValidAccentColor } from "@/lib/validation";
import { setActivityHidden } from "@/lib/activity";
import { getUiSoundPrefs, setUiSoundPrefs, playUiSound, type UiSoundPrefs } from "@/lib/uiSounds";
import {isAllowedPostImageUrl, optimizedAvatarUrl, cssBackgroundUrl} from "@/lib/imagekitUrl";

const fetcher = async (url: string) => {
  const r = await fetch(url);
  if (!r.ok) return undefined;
  return r.json();
};

// 2026-11-20 07:41 #6: 失敗時に throw する fetcher。フォロー申請一覧・
// 投稿通知の購読一覧で使い、API 失敗時に「ありません」と誤表示しない。
const strictFetcher = async (key: string | readonly unknown[]) => {
  const r = await fetch(swrRequestUrl(key));
  if (!r.ok) throw new Error(`読み込みに失敗しました (${r.status})`);
  return r.json();
};

const THEMES = [
  { id: "dark", name: "ダーク(既定)", color: "#313338" },
  { id: "light", name: "ライト", color: "#FFFFFF" },
  { id: "midnight", name: "ミッドナイト", color: "#000000" },
  { id: "ocean", name: "オーシャン", color: "#0F1B2D" },
  { id: "forest", name: "フォレスト", color: "#1A2820" },
  { id: "rose", name: "ローズ", color: "#2D1B24" },
];

const UI_MODES = [
  { id: "discord", name: "Discordモード", desc: "Discordに最も近い、サーバー・チャンネル・ボイス中心の没入レイアウト", icon: MessageSquare },
  { id: "x", name: "Xモード", desc: "Xに近いタイムライン体験。丸みや余白もX寄りに調整", icon: Rss },
  { id: "hybrid", name: "ハイブリッドモード(推奨)", desc: "サーバーレール・タイムライン・DM全てを1画面に統合", icon: LayoutGrid },
];

// 2026-12-10 連続スイープ 0741 #4: ?tab= の同期専用コンポーネント。
// useSearchParams は Suspense 境界が要るため SettingsPage 本体ではなく
// 別コンポーネントにし、<Suspense> で包んで使う。searchParams の変化に
// 反応する effect なので、設定画面にいるまま通知等から
// /settings?tab=privacy へクライアント遷移してもタブが切り替わる。
// （従来はマウント時に window.location.search を読むだけだったため、
// 既に /settings にいると再マウントされずタブが変わらなかった。）
// 2026-12-08 連続スイープ 0741 #14: 全タブを受け付ける。未知値は既定の
// profile のままにする。
const SETTINGS_TABS = ["profile", "appearance", "uimode", "password", "privacy", "notifications", "voice", "devices", "accounts", "ai", "support", "trash"] as const;
type SettingsTabId = (typeof SETTINGS_TABS)[number];

function SettingsTabSync({ onTab }: { onTab: (t: SettingsTabId) => void }) {
  const searchParams = useSearchParams();
  const tabParam = searchParams.get("tab");
  useEffect(() => {
    if (tabParam && (SETTINGS_TABS as readonly string[]).includes(tabParam)) {
      onTab(tabParam as SettingsTabId);
    } else if (!tabParam) {
      // 2026-12-10 連続スイープ 1541 #6: ?tab= が無い URL は既定タブ。
      // 戻るボタンで素の /settings に戻ったときもプロフィールに戻す。
      // 無いと URL（?tab= なし）とタブ（直前のタブ）が食い違う。
      // 未知の ?tab= 値は従来どおり現タブのままとする。
      onTab("profile");
    }
  }, [tabParam, onTab]);
  return null;
}

export default function SettingsPage() {
  // 2026-11-22 1541 #2: /api/me は strictFetcher にする。従来の fetcher は
  // 失敗時に undefined を返し、読込前に「保存」を押すと空のプロフィールで
  // 全項目が上書きされた。失敗時は error を表示する。
  // 2026-12-13 連続スイープ 2341 #1: SWR キーに閲覧者 ID を含め、
  // マウント時は必ず再検証する。切替直後 (別タブ切替含む) に旧
  // アカウントの me キャッシュでフォーム初期化・操作させない。
  // 再検証が成功するまでは下のゲートで画面自体を出さない。
  const { data: session, status: sessionStatus } = useSession();
  const viewerId = (session?.user as any)?.id as string | undefined;
  const { data: me, error: meError, mutate, isValidating: meValidating } = useSWR(
    viewerId ? ["/api/me", viewerId] : null,
    strictFetcher,
    { shouldRetryOnError: false, dedupingInterval: 0, revalidateOnMount: true }
  );
  const [meValidatedId, setMeValidatedId] = useState<string | null>(null);
  useEffect(() => {
    if (me?.id && !meValidating && !meError) setMeValidatedId(me.id);
  }, [me, meValidating, meError]);
  const [tab, setTab] = useState<SettingsTabId>("profile");
  const [tabQuery, setTabQuery] = useState("");
  const tabHit = (id: string) => TAB_KEYWORDS[id].toLowerCase().includes(tabQuery.trim().toLowerCase());
  const noTabHit = !Object.keys(TAB_KEYWORDS).some(tabHit);
  const mainScrollRef = useRef<HTMLElement>(null);
  // D4: Esc で設定を閉じる（閉じるボタンの ESC 表示どおり。/home へ戻る）。
  // 入力欄での Esc はブラウザ既定のままにするため、入力要素に
  // フォーカスがある時は閉じない。
  const router = useRouter();
  // 2026-12-17 日次 #5: 未保存のプロフィール/AIデータ編集がある間は
  // 離脱前に確認する。dirty 判定は baseline 比較で下部で行い、ここでは
  // ref 経由で読む (ESC・リンククリック・戻る・リロード共通)。
  const unsavedRef = useRef(false);
  const unsavedGuardRef = useRef(false);
  const unsavedLeavingRef = useRef(false);
  const confirmUnsavedLeave = () =>
    !unsavedRef.current ||
    window.confirm("未保存の変更があります。保存せずに離れると変更は失われます。離れますか？");
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      const el = document.activeElement as HTMLElement | null;
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable)) return;
      // #5: ESC で閉じる前に未保存確認 (× と同じ)。
      if (!confirmUnsavedLeave()) return;
      router.push("/home");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [router]);
  // #5: 設定画面内のリンク (×・サイドバー外への導線等) でも離脱確認する。
  // 設定タブ間の遷移 (/settings 自体) は編集が保持されるため確認しない。
  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      if (!unsavedRef.current || e.defaultPrevented) return;
      if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const anchor = (e.target as HTMLElement | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!anchor || anchor.target === "_blank" || anchor.hasAttribute("download")) return;
      let url: URL;
      try {
        url = new URL(anchor.href, window.location.href);
      } catch {
        return;
      }
      if (url.origin !== window.location.origin) return;
      if (url.pathname === "/settings") return;
      if (!confirmUnsavedLeave()) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // D4: タブ切替時はスクロール位置を先頭に戻す（Discordと同じ。
  // 従来は .settings-page-main のスクロール位置がタブをまたいで
  // 持ち越され、別タブが途中から表示されていた）。
  useEffect(() => {
    mainScrollRef.current?.scrollTo({ top: 0 });
  }, [tab]);
  // 2026-12-10 連続スイープ 1541 #6: タブ切替を URL の ?tab= にも書く。
  // router.push を使う。スイープの修正案は replace だが、replace は履歴を
  // 置き換えるため戻るボタンでタブを辿れない。影響に「戻るボタンも効かない」
  // が含まれるため、履歴に残る push を採用する（タブ切替のたびに履歴が
  // 1件増えるが、それが戻るボタンでタブを辿れる条件）。同じタブの再
  // クリックでは履歴を増やさない。SettingsTabSync は ?tab= の変化で同じ
  // 値を setTab するだけのため、push とのループは起きない。
  const goTab = (t: SettingsTabId) => {
    if (t === tab) return;
    setTab(t);
    router.push(`/settings?tab=${t}`, { scroll: false });
  };
  // 2026-12-10 連続スイープ 0741 #4: ?tab= の同期は SettingsTabSync
  //（このファイルのモジュールレベル関数。JSX 先頭で <Suspense> に包んで
  // 描画）に移した。useSearchParams＋effect で searchParams の変化に
  // 反応するため、設定画面にいるままのクライアント遷移でもタブが変わる。
  // （従来はマウント時に window.location.search を読むだけで、既に
  // /settings にいると再マウントされずタブが変わらなかった。）
  // 2026-11-21: ?tab=trash でゴミ箱タブを直接開ける (プロフィール画面の
  // 「ゴミ箱」リンク用)。2026-11-27 AI-UI第3波 3-4 (D-U3): ?tab=privacy
  // でもプライバシータブを直接開ける (通知のフォロー申請リンク用)。
  const [msg, setMsg] = useState("");
  const [savingProfile, setSavingProfile] = useState(false);
  // B3 (2026-11-18 23:41): パスワード変更の連打ガード (saveProfile の
  // savingProfile と同じ方式)。並走すると 2 本目が「現在のパスワードが違います」になる。
  const [changingPassword, setChangingPassword] = useState(false);
  const [savedAccounts, setSavedAccounts] = useState<SavedAccount[]>([]);
  const [switchUsername, setSwitchUsername] = useState("");
  const [switchPassword, setSwitchPassword] = useState("");
  const [switchLoading, setSwitchLoading] = useState(false);
  const [quickSwitchUsername, setQuickSwitchUsername] = useState("");
  // 2026-11-30 連続スイープ 2341 #9: 復旧コードは SettingsPage 側の state で
  // 持つ。従来は RecoveryCodeCard 内の useState だったため、アカウントタブ
  // 以外へ移るとアンマウントされて発行直後のコードが消えた。
  const [recoveryCode, setRecoveryCode] = useState<string | null>(null);
  const [recoveryCodeExpiresAt, setRecoveryCodeExpiresAt] = useState<string | null>(null);
  const [reissuingUsername, setReissuingUsername] = useState("");
  // 2026-11-29 連続スイープ 1541 #1: アバター／バナーアップロード中フラグと世代トークン。
  const [uploadingAvatar, setUploadingAvatar] = useState(false);
  const [uploadingBanner, setUploadingBanner] = useState(false);
  const avatarUploadGenRef = useRef(0);
  const bannerUploadGenRef = useRef(0);
  // 2026-11-29 連続スイープ 1541 #20: AIデータ保存中フラグ。
  const [savingAi, setSavingAi] = useState(false);
  // 2026-11-29 連続スイープ 1541 #9: UIモード保存中ガード＋リロードタイマー（最大1回）。
  const [savingUiMode, setSavingUiMode] = useState(false);
  const savingUiModeRef = useRef(false);
  const uiModeReloadTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const privacySavingRef = useRef(false);
  const [privacySaving, setPrivacySaving] = useState(false);
  // 2026-11-30 連続スイープ 2341 #11: togglePrivate 専用の in-flight ガード。
  // privacySaving は patchPrivacy() 内でしか立たないため、申請件数フェッチ
  // 中のダブルクリックをここで防ぐ。
  const togglePrivateInFlightRef = useRef(false);
  // 2026-11-29 連続スイープ 1541 #8: 通知トグルのキー単位 in-flight ガード。
  const notifyInFlightRef = useRef(new Set<string>());
  const notifyBannerInFlightRef = useRef(false);
  const sensitiveInFlightRef = useRef(false);
  // 2026-11-29 連続スイープ 1541 #16: トークン再発行クールダウンの期限（ms epoch）と表示用現在時刻。
  const [reissueCooldownUntil, setReissueCooldownUntil] = useState(0);
  const [reissueCooldownUsername, setReissueCooldownUsername] = useState("");
  const [cooldownNow, setCooldownNow] = useState(0);
  // 2026-11-29 連続スイープ 1541 #2: 外観デバウンスの保留分＋サーバー値（アンマウント時フラッシュ用）。
  const appearancePendingRef = useRef<{ theme: string; accent: string } | null>(null);
  // 2026-11-30 連続スイープ 2341 #29: 外観 PATCH の世代カウンタ（アバター
  // アップロードと同じ方式）。遅い古い PATCH が新しいテーマを上書きしない。
  const appearanceGenRef = useRef(0);
  // 2026-12-13 連続スイープ 1541 #44: 外観 PATCH を直列化するキュー。
  // 世代ガードだけでは到着順逆転でサーバー値が古いテーマに戻った。
  const appearanceChainRef = useRef<Promise<void>>(Promise.resolve());
  const appearanceRequestSeqRef = useRef(0);
  const meRef = useRef<any>(null);
  // 2026-11-29 連続スイープ 1541 #19: msg 自動消去タイマー。
  const msgTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // 2026-11-29 連続スイープ 1541 #19: タブ切替で msg をクリアする。
  // 従来はプロフィールタブの成功メッセージが別タブに移っても残った。
  useEffect(() => {
    setMsg("");
  }, [tab]);
  // 2026-11-29 連続スイープ 1541 #19: msg は 8 秒で自動消去する。
  useEffect(() => {
    if (!msg) return;
    if (msgTimerRef.current) clearTimeout(msgTimerRef.current);
    msgTimerRef.current = setTimeout(() => setMsg(""), 8000);
    return () => {
      if (msgTimerRef.current) clearTimeout(msgTimerRef.current);
    };
  }, [msg]);
  // 2026-11-29 連続スイープ 1541 #16: クールダウン表示の 1 秒刻み更新。期限切れで解除する。
  useEffect(() => {
    if (!reissueCooldownUntil) return;
    setCooldownNow(Date.now());
    const t = setInterval(() => {
      const now = Date.now();
      setCooldownNow(now);
      if (now >= reissueCooldownUntil) setReissueCooldownUntil(0);
    }, 1000);
    return () => clearInterval(t);
  }, [reissueCooldownUntil]);

  const [displayName, setDisplayName] = useState("");
  const [bio, setBio] = useState("");
  const [profileLocation, setProfileLocation] = useState("");
  const [website, setWebsite] = useState("");
  const [birthday, setBirthday] = useState("");
  const [avatarUrl, setAvatarUrl] = useState("");
  const [bannerUrl, setBannerUrl] = useState("");
  const [xHandle, setXHandle] = useState("");
  const [instagramHandle, setInstagramHandle] = useState("");
  const [username, setUsername] = useState("");
  const [theme, setTheme] = useState("dark");
  const [accentColor, setAccentColor] = useState("#5865F2");
  const [customStatus, setCustomStatus] = useState("");
  const [aiPersonaNotes, setAiPersonaNotes] = useState("");
  const [avatarDecoration, setAvatarDecoration] = useState<string | null>(null);
  const [equippedBadges, setEquippedBadges] = useState<string[]>([]);
  const [uiMode, setUiMode] = useState("hybrid");
  const [isPrivate, setIsPrivate] = useState(false);
  const [hideOnlineStatus, setHideOnlineStatus] = useState(false);
  // Discord風アクティビティ表示の公開設定。
  // 2026-12-10 連続スイープ 1541 #1: サーバー側 (User.hideActivity) が正。
  // localStorage はこの端末の送信ゲート用キャッシュで、me 読込時に
  // サーバー値で上書きする (ローカル値からサーバーへは移行しない)。
  const [hideActivity, setHideActivity] = useState(false);
  // 2026-12-10 連続スイープ 0741 #9: プロフィールタブの改名用と
  // パスワードタブで state を分ける。従来は1つの state を共用し、
  // 改名用に打ったパスワードがパスワードタブに残った（逆も同様）。
  const [profileCurrentPassword, setProfileCurrentPassword] = useState("");
  const [passwordCurrentPassword, setPasswordCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [newPassword2, setNewPassword2] = useState("");
  // 2026-12-07 blitz C1 (2341 #11): パスワードタブの表示切替。LoginForm と
  // 同じ Eye/EyeOff ボタン＋autoComplete (日次 #23 の LoginForm 修正と同形)。
  const [showCurrentPassword, setShowCurrentPassword] = useState(false);
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [showNewPassword2, setShowNewPassword2] = useState(false);
  // 2026-12-07 連続スイープ 1541 #12: パスワードタブ以外 (プロフィールタブの
  // 現在のパスワード・アカウントタブの切替パスワード) の表示切替も付ける。
  // パスワードタブの state とは別にする (タブを跨いで連動しないため)。
  const [showProfileCurrentPassword, setShowProfileCurrentPassword] = useState(false);
  const [showSwitchPassword, setShowSwitchPassword] = useState(false);
  const [notifyPrefs, setNotifyPrefs] = useState({
    notifyLikes: true,
    notifyReposts: true,
    notifyReplies: true,
    notifyMentions: true,
    notifyFollows: true,
    notifyGameHosted: true,
    notifyAnnouncement: true,
    notifyPosts: true,
    notifyFollowRequests: true,
    notifyQuotes: true,
    notifyGroups: true,
  });
  // 通知バナーの表示（既定ON）。OFF にしても赤バッジ・未読・通知一覧は更新される。
  const [notifyBanner, setNotifyBanner] = useState(true);
  // UI効果音（C提案）：この端末だけの設定（localStorage）。
  const [uiSoundPrefs, setUiSoundPrefsState] = useState<UiSoundPrefs>(() => getUiSoundPrefs());
  // センシティブな投稿の表示方法: "show" | "blur" | "hide"（既定は blur）
  const [sensitiveVisibility, setSensitiveVisibility] = useState<"show" | "blur" | "hide">("blur");
  const [bgmEnabled, setBgmEnabled] = useState(false);
  const [bgmSong, setBgmSong] = useState<IllitSongId>("magnetic");
  const [bgmVolume, setBgmVolume] = useState(1);
  const [bgmArtist, setBgmArtist] = useState<MusicArtistId | "all">("all");
  // 2026-12-13 連続スイープ 1541 #48: BGM 曲リストは全曲を一度に
  // 描画せず、表示件数を区切る（アーティスト切替で先頭に戻す）。
  const [bgmVisibleCount, setBgmVisibleCount] = useState(60);

  useEffect(() => {
    setSavedAccounts(readSavedAccounts());
  }, []);

  // ILLIT BGM 設定 (localStorage)。サーバーには保存しない。
  useEffect(() => {
    setBgmEnabled(getIllitBgmEnabled());
    setBgmSong(getIllitBgmSong());
    setBgmVolume(getIllitBgmVolume());
  }, []);

  const changeIllitBgmEnabled = (next: boolean) => {
    setBgmEnabled(next);
    setIllitBgmEnabled(next);
    notifyIllitBgmChanged();
    setMsg(next ? "BGMをオンにしました" : "BGMをオフにしました");
  };

  const changeIllitBgmSong = (id: IllitSongId) => {
    setBgmSong(id);
    setIllitBgmSong(id);
    notifyIllitBgmChanged();
  };

  // 2026-12-13 連続スイープ 0741 #6: トグル初期値は localStorage
  // (アカウント共通キー) から読まない。me 読込時にサーバー値で同期する
  // まで既定 false のままにする (別アカウントの値で表示・操作しない)。

  // 2026-11-20 07:41 #3: フォーム state は初回だけサーバー値で初期化する。
  // 従来は me が変わるたびに全項目を上書きしていたため、別タブでの保存
  // (mutate) で未保存の編集中内容が消えた。テーマ適用・端末キャッシュ等の
  // 副作用は毎回行う。
  const formInitializedRef = useRef(false);
  // 2026-12-12 連続スイープ 2341 #10: 直前の me を保持し、再取得時に
  // 「ローカルで編集中か」を判定する。即時保存系 state は、ローカル値が
  // 直前のサーバー値と一致する (= 未編集) ときだけ新しいサーバー値へ
  // 同期する。従来は初回初期化のみで、他端末／他タブの変更が古い
  // ローカル値の自動 PATCH で巻き戻った。
  const prevMeRef = useRef<any>(null);
  // 2026-12-12 連続スイープ 2341 #24: 保存中に編集した内容が完了時同期で
  // 消えないよう、最新フォーム値を ref で読む。
  const profileFieldsRef = useRef<any>({});
  const appearanceRef = useRef({ theme: "dark", accentColor: "#5865F2" });
  // 2026-12-13 連続スイープ 1541 K3: プロフィール本文系の差分基準は
  // 初期化時（＋未編集項目の同期時）スナップショットにする。従来は
  // 最新の me と比べていたため、他端末で bio 等が変わると未編集の
  // 古いローカル値が「差分」として送信され、他端末の変更を巻き戻した。
  const profileBaselineRef = useRef<any>(null);
  const profileSnapshot = (m: any): any => ({
    displayName: m.displayName || "",
    bio: m.bio || "",
    location: m.location || "",
    website: m.website || "",
    birthday: m.birthday ? new Date(m.birthday).toISOString().slice(0, 10) : "",
    avatarUrl: m.avatarUrl || "",
    bannerUrl: m.bannerUrl || "",
    xHandle: normalizeSocialHandle(m.xHandle),
    instagramHandle: normalizeSocialHandle(m.instagramHandle),
    username: m.username || "",
    customStatus: m.customStatus || "",
    aiPersonaNotes: m.aiPersonaNotes || "",
    avatarDecoration: m.avatarDecoration || null,
    badges: m.badges || [],
  });
  // 2026-12-13 連続スイープ 1541 #31: 現在アカウントを「端末から削除」
  // したら、このセッション中は me 再取得で再保存しない。
  const forgottenCurrentRef = useRef(new Set<string>());
  useEffect(() => {
    if (me) {
      meRef.current = me;
      const prevMe = prevMeRef.current;
      // 2026-12-13 連続スイープ 1541 #22: 別タブでアカウント切替され
      // me.id が変わったら、旧アカウントのフォーム・機密欄を新
      // アカウントへ書き込む前にクリアしてリロードする。
      if (prevMe?.id && me.id && prevMe.id !== me.id) {
        setProfileCurrentPassword("");
        setPasswordCurrentPassword("");
        setNewPassword("");
        setNewPassword2("");
        setSwitchPassword("");
        setRecoveryCode(null);
        setRecoveryCodeExpiresAt(null);
        try {
          sessionStorage.removeItem("xcord:preview:theme");
          sessionStorage.removeItem("xcord:preview:accent");
        } catch {}
        location.reload();
        return;
      }
      // 2341 #1: 再検証が終わるまでは旧キャッシュで初期化・
      // 保存済みアカウント更新・トークン再発行をしない。
      if (meValidatedId !== me.id) return;
      if (!formInitializedRef.current) {
        formInitializedRef.current = true;
        setDisplayName(me.displayName || "");
        setBio(me.bio || "");
        setProfileLocation(me.location || "");
        setWebsite(me.website || "");
        setBirthday(me.birthday ? new Date(me.birthday).toISOString().slice(0, 10) : "");
        setAvatarUrl(me.avatarUrl || "");
        setBannerUrl(me.bannerUrl || "");
        setXHandle(normalizeSocialHandle(me.xHandle));
        setInstagramHandle(normalizeSocialHandle(me.instagramHandle));
        setUsername(me.username || "");
        setTheme(me.theme || "dark");
        setAccentColor(me.accentColor || "#5865F2");
        setCustomStatus(me.customStatus || "");
        setAiPersonaNotes(me.aiPersonaNotes || "");
        setAvatarDecoration(me.avatarDecoration || null);
        setEquippedBadges(me.badges || []);
        setUiMode(me.uiMode || "hybrid");
        setIsPrivate(!!me.isPrivate);
        setHideOnlineStatus(!!me.hideOnlineStatus);
        // 2026-12-10 連続スイープ 1541 #1: hideActivity はサーバー値を正とする。
        // 2026-12-13 連続スイープ 0741 #6: localStorage はアカウント共通の
        // 単一キーのため、別アカウント/他端末で OFF にした設定を、古い
        // localStorage=true が「移行」として PATCH true で巻き戻していた。
        // 移行は廃止し、サーバー値をこの端末の送信ゲートへ常に同期する
        // (サーバー false なら古い true キャッシュも上書きして消す)。
        setHideActivity(!!me.hideActivity);
        setActivityHidden(!!me.hideActivity);
        setNotifyPrefs({
          notifyLikes: me.notifyLikes !== false,
          notifyReposts: me.notifyReposts !== false,
          notifyReplies: me.notifyReplies !== false,
          notifyMentions: me.notifyMentions !== false,
          notifyFollows: me.notifyFollows !== false,
          notifyGameHosted: me.notifyGameHosted !== false,
          notifyAnnouncement: me.notifyAnnouncement !== false,
          notifyPosts: me.notifyPosts !== false,
          notifyFollowRequests: me.notifyFollowRequests !== false,
          notifyQuotes: me.notifyQuotes !== false,
          notifyGroups: me.notifyGroups !== false,
        });
        setNotifyBanner(me.notifyBanner !== false);
        setSensitiveVisibility(["show", "blur", "hide"].includes(me.sensitiveVisibility) ? me.sensitiveVisibility : "blur");
        profileBaselineRef.current = profileSnapshot(me);
      } else if (prevMe) {
        // 2341 #10: 即時保存系だけ、未編集の項目を新しいサーバー値へ同期する。
        // プロフィール本文系は編集中の入力を消さないため同期せず、
        // saveProfile の差分送信で他端末の変更を巻き戻さない。
        const syncImmediate = (local: any, prevVal: any, nextVal: any, setter: (v: any) => void) => {
          if (local === prevVal && nextVal !== prevVal) setter(nextVal);
        };
        syncImmediate(theme, prevMe.theme || "dark", me.theme || "dark", setTheme);
        syncImmediate(accentColor, prevMe.accentColor || "#5865F2", me.accentColor || "#5865F2", setAccentColor);
        syncImmediate(uiMode, prevMe.uiMode || "hybrid", me.uiMode || "hybrid", setUiMode);
        syncImmediate(isPrivate, !!prevMe.isPrivate, !!me.isPrivate, setIsPrivate);
        syncImmediate(hideOnlineStatus, !!prevMe.hideOnlineStatus, !!me.hideOnlineStatus, setHideOnlineStatus);
        if (hideActivity === !!prevMe.hideActivity && !!me.hideActivity !== !!prevMe.hideActivity) {
          setHideActivity(!!me.hideActivity);
          setActivityHidden(!!me.hideActivity);
        }
        syncImmediate(notifyBanner, prevMe.notifyBanner !== false, me.notifyBanner !== false, setNotifyBanner);
        const prevSensitive = ["show", "blur", "hide"].includes(prevMe.sensitiveVisibility) ? prevMe.sensitiveVisibility : "blur";
        const nextSensitive = ["show", "blur", "hide"].includes(me.sensitiveVisibility) ? me.sensitiveVisibility : "blur";
        syncImmediate(sensitiveVisibility, prevSensitive, nextSensitive, setSensitiveVisibility);
        // K3: プロフィール本文系も未編集項目だけ新しいサーバー値へ
        // 同期し、差分基準（baseline）もその項目だけ進める。編集中の
        // 項目は入力も基準もそのままなので、保存時にその項目だけ送る。
        const prevSnap = profileSnapshot(prevMe);
        const nextSnap = profileSnapshot(me);
        if (!profileBaselineRef.current) profileBaselineRef.current = { ...prevSnap };
        const syncProfileField = (local: any, key: string, setter: (v: any) => void) => {
          if (local === prevSnap[key]) {
            if (nextSnap[key] !== prevSnap[key]) setter(nextSnap[key]);
            profileBaselineRef.current[key] = nextSnap[key];
          }
        };
        syncProfileField(displayName, "displayName", setDisplayName);
        syncProfileField(bio, "bio", setBio);
        syncProfileField(profileLocation, "location", setProfileLocation);
        syncProfileField(website, "website", setWebsite);
        syncProfileField(birthday, "birthday", setBirthday);
        syncProfileField(avatarUrl, "avatarUrl", setAvatarUrl);
        syncProfileField(bannerUrl, "bannerUrl", setBannerUrl);
        syncProfileField(xHandle, "xHandle", setXHandle);
        syncProfileField(instagramHandle, "instagramHandle", setInstagramHandle);
        syncProfileField(username, "username", setUsername);
        syncProfileField(customStatus, "customStatus", setCustomStatus);
        syncProfileField(aiPersonaNotes, "aiPersonaNotes", setAiPersonaNotes);
        syncProfileField(avatarDecoration, "avatarDecoration", setAvatarDecoration);
        if (JSON.stringify(equippedBadges) === JSON.stringify(prevSnap.badges)) {
          if (JSON.stringify(nextSnap.badges) !== JSON.stringify(prevSnap.badges)) setEquippedBadges(nextSnap.badges);
          profileBaselineRef.current.badges = nextSnap.badges;
        }
        const notifyKeys = Object.keys(notifyPrefs) as (keyof typeof notifyPrefs)[];
        const mergedNotify = { ...notifyPrefs };
        let notifyChanged = false;
        for (const key of notifyKeys) {
          const prevVal = (prevMe as any)[key] !== false;
          const nextVal = (me as any)[key] !== false;
          if (notifyPrefs[key] === prevVal && nextVal !== prevVal) {
            mergedNotify[key] = nextVal;
            notifyChanged = true;
          }
        }
        if (notifyChanged) setNotifyPrefs(mergedNotify);
      }
      prevMeRef.current = me;
      // 2341 #10: ローカルで編集中 (直前のサーバー値と不一致) のテーマ／
      // 色はプレビューを維持し、再取得で旧サーバー値へ戻さない。
      const themeDiverged = !!prevMe && theme !== (prevMe.theme || "dark");
      const accentDiverged = !!prevMe && accentColor !== (prevMe.accentColor || "#5865F2");
      document.documentElement.className = themeDiverged ? theme : me.theme || "dark";
      // 既存の不正な accentColor は --accent に入れない (無効な CSS 変数になるため)。
      const appliedAccent = accentDiverged ? accentColor : me.accentColor;
      document.documentElement.style.setProperty("--accent", isValidAccentColor(appliedAccent) ? appliedAccent : "#5865F2");
      // 2026-11-29 連続スイープ 1541 #21: refetch のたびに lastUsedAt を
      // 書き換えないよう、切替時フラグなし（= 既存の lastUsedAt を維持）で保存する。
      // 実際の切替時は activate/パスワード切替経路が lastUsedAt を更新する。
      // #31: 「端末から削除」した現在アカウントは再保存しない。
      const forgottenCurrent = forgottenCurrentRef.current.has(String(me.username || "").toLowerCase());
      if (!forgottenCurrent) saveAccount({ username: me.username, displayName: me.displayName, avatarUrl: me.avatarUrl }, { updateLastUsedAt: false });
      // 切替トークンが未発行の場合だけ再発行を試みる（トークンがある場合は
      // 再発行しない。他端末の未使用トークンを潰さないため）。
      if (!forgottenCurrent) ensureSwitchToken({ username: me.username, displayName: me.displayName, avatarUrl: me.avatarUrl });
      setSavedAccounts(readSavedAccounts());
    }
  }, [me, meValidatedId]);

  // 2026-12-10 連続スイープ 0741 #12: 保存成功時にレスポンスの user
  // （サーバーで trim 済みの正規値）でフォーム state を同期する。従来は
  // mutate() 後の再取得が formInitializedRef に阻まれ、末尾スペース付きの
  // 表示名がフォームに残ったままになった。サーバーが正規化しない項目は
  // 同じ値が返るため、そのまま代入してよい。
  // 2026-12-12 連続スイープ 2341 #24: 保存開始時の送信値 (sent) と現在の
  // 入力が一致する項目だけ同期する。保存中に編集した項目は上書きしない。
  profileFieldsRef.current = { displayName, bio, profileLocation, website, xHandle, instagramHandle, username };
  appearanceRef.current = { theme, accentColor };
  const syncProfileFormFromUser = (u: any, sent?: any) => {
    if (!u) return;
    // K3: 保存成功時のサーバー値を差分基準にする。保存中に再編集した
    // 項目は基準と食い違うため、次回保存でその分だけ送られる。
    if (profileBaselineRef.current) {
      const snap = profileSnapshot({ ...meRef.current, ...u });
      for (const key of Object.keys(snap)) {
        if (u[key] !== undefined || key === "location" || key === "birthday") profileBaselineRef.current[key] = snap[key];
      }
    }
    const cur = profileFieldsRef.current;
    const untouched = (field: string) => !sent || cur[field] === sent[field];
    if (untouched("displayName")) {
      if (typeof u.displayName === "string") setDisplayName(u.displayName);
    }
    if (untouched("bio")) {
      if (typeof u.bio === "string") setBio(u.bio);
      if (u.bio === null) setBio("");
    }
    if (untouched("profileLocation")) {
      if (typeof u.location === "string") setProfileLocation(u.location);
      if (u.location === null) setProfileLocation("");
    }
    if (untouched("website")) {
      if (typeof u.website === "string") setWebsite(u.website);
      if (u.website === null) setWebsite("");
    }
    if (untouched("xHandle")) {
      if (typeof u.xHandle === "string") setXHandle(normalizeSocialHandle(u.xHandle));
      if (u.xHandle === null) setXHandle("");
    }
    if (untouched("instagramHandle")) {
      if (typeof u.instagramHandle === "string") setInstagramHandle(normalizeSocialHandle(u.instagramHandle));
      if (u.instagramHandle === null) setInstagramHandle("");
    }
    if (untouched("username") && typeof u.username === "string") setUsername(u.username);
  };

  const saveProfile = async () => {
    if (savingProfile) return;
    // 2026-11-22 1541 #2: me が読めていない間は保存しない。読込前・読込失敗時に
    // 空の state を送ると表示名・自己紹介・アバター等が一斉に消える。
    if (!me) {
      setMsg("プロフィール情報を読み込めていません。少し待ってからもう一度お試しください");
      return;
    }
    setSavingProfile(true);
    try {
    // 2026-11-26 日次 #2: avatarUrl / bannerUrl は me から変わったときだけ送る。
    // B1以前の任意ホストURLを持つユーザーが、表示名だけの変更でもサーバーの
    // allowlist 400 で弾かれるのを防ぐ（サーバー側でも未変更値は 400 対象外）。
    // 2026-12-12 連続スイープ 2341 #10: 差分項目だけ送る。従来は全項目
    // 一括送信で、開いたままの設定画面から保存すると他端末／他タブの
    // 変更を古い値で巻き戻した。
    const sent = { displayName, bio, profileLocation, website, xHandle, instagramHandle, username };
    // K3: 差分は初期化時スナップショット（baseline）基準。最新 me と
    // 比べると、他端末で変わった未編集項目まで古い値で送ってしまう。
    const base = profileBaselineRef.current ?? profileSnapshot(me);
    const payload: any = {};
    if (displayName !== base.displayName) payload.displayName = displayName;
    if (bio !== base.bio) payload.bio = bio;
    if (profileLocation !== base.location) payload.location = profileLocation;
    if (website !== base.website) payload.website = website;
    if (birthday !== base.birthday) payload.birthday = birthday || null;
    if (normalizeSocialHandle(xHandle) !== base.xHandle) payload.xHandle = normalizeSocialHandle(xHandle);
    if (normalizeSocialHandle(instagramHandle) !== base.instagramHandle) payload.instagramHandle = normalizeSocialHandle(instagramHandle);
    if (customStatus !== base.customStatus) payload.customStatus = customStatus;
    if (aiPersonaNotes !== base.aiPersonaNotes) payload.aiPersonaNotes = aiPersonaNotes;
    if (avatarDecoration !== base.avatarDecoration) payload.avatarDecoration = avatarDecoration;
    if (JSON.stringify(equippedBadges) !== JSON.stringify(base.badges || [])) payload.badges = equippedBadges;
    if (avatarUrl !== base.avatarUrl) payload.avatarUrl = avatarUrl;
    if (bannerUrl !== base.bannerUrl) payload.bannerUrl = bannerUrl;
    // 2026-11-26 日次 #17: ユーザー名変更はプロフィール保存と別リクエストにする。
    // 従来は1つのPATCHにまとめていたため、パスワード間違いでプロフィール側の
    // 変更も一緒に捨てられていた。先にプロフィールだけ保存し、成功したら
    // ユーザー名変更だけ別PATCHで送る。
    const newUsername = username.trim();
    const wantsRename = newUsername !== "" && newUsername !== me?.username;
    // 2026-11-29 連続スイープ 1541 #17: 改名は PATCH の前に検証する。
    // 従来は 1〜2 文字の改名や currentPassword 空の改名も第2 PATCH に送り、
    // プロフィール本体の保存後にサーバーに拒否される半成功になっていた。
    if (wantsRename) {
      if (newUsername.length < 3 || newUsername.length > 20) {
        setMsg("ユーザー名は3〜20文字で入力してください");
        return;
      }
      if (!profileCurrentPassword.trim()) {
        setMsg("ユーザー名を変更するには現在のパスワードを入力してください");
        return;
      }
      // 2026-12-17 日次 #20: ユーザー名変更は保存前に確認する。入力は
      // 小文字化・使えない文字の除去で無言変換されるため、最終形を
      // ここで見せてから実行する。
      if (!window.confirm(`ユーザー名を @${me.username} から @${newUsername} に変更しますか？プロフィールのURLも変わります。`)) {
        setMsg("ユーザー名の変更をキャンセルしました（他の変更も保存されていません）");
        return;
      }
    }

    // 2341 #10: 差分が無ければ PATCH 自体を送らない (改名のみの場合は
    // 下の改名 PATCH だけ送る)。
    let data: any = { user: me };
    if (Object.keys(payload).length > 0) {
      const res = await fetch("/api/me", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setMsg(`${data.error || "プロフィールの保存に失敗しました"}（ユーザー名の変更は行われていません）`);
        return;
      }
      // 2026-12-17 日次 #5: 保存できた項目は baseline を進める。応答 user に
      // 含まれない項目 (バッジ等) があると syncProfileFormFromUser だけでは
      // baseline が古いまま残り、保存後も「未保存」表示が消えなかった。
      // 保存中に再編集した項目は現在値と食い違うため未保存のまま残る。
      if (profileBaselineRef.current) {
        for (const key of Object.keys(payload)) {
          profileBaselineRef.current[key] = key === "birthday" ? (payload[key] || "") : payload[key];
        }
      }
    }
    if (!wantsRename) {
      syncProfileFormFromUser(data.user, sent);
      setMsg(Object.keys(payload).length > 0 ? "プロフィールを保存しました" : "変更はありません");
      if (Object.keys(payload).length > 0) mutate();
      return;
    }
    // ユーザー名変更だけ別PATCH。失敗してもプロフィール側は保存済みで、
    // メッセージで何が保存され何が保存されなかったか分かるようにする。
    const res2 = await fetch("/api/me", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: newUsername, currentPassword: profileCurrentPassword }),
    });
    const data2 = await res2.json().catch(() => ({}));
    if (!res2.ok) {
      setMsg(`プロフィールは保存しましたが、ユーザー名の変更に失敗しました（${data2.error || "変更できませんでした"}）。ユーザー名は変更されていません`);
      // 2026-11-30 連続スイープ 2341 #12: 改名失敗時は入力欄を現在の
      // ユーザー名に戻す。従来は失敗した新名が残り、formInitializedRef が
      // 再取得した me からの再初期化を防ぐため、失敗した改名を黙って
      // 再試行する形になっていた。
      // 2341 #24: 保存中にユーザー名を再編集していたら上書きしない。
      if (profileFieldsRef.current.username === username) setUsername(me.username);
      syncProfileFormFromUser(data.user, sent);
      mutate();
      return;
    }
    // 2026-11-26 日次 #16: 改名成功時に旧名の保存済みアカウント行を新名へ移行する。
    const oldUsername = me.username;
    // #5: 改名成功で baseline のユーザー名も進める (未保存表示を消す)。
    if (profileBaselineRef.current) profileBaselineRef.current.username = newUsername;
    renameSavedAccount(oldUsername, newUsername);
    setSavedAccounts(readSavedAccounts());
    syncProfileFormFromUser(data2.user, sent);
    setProfileCurrentPassword("");
    setMsg("プロフィールを保存しました。ユーザー名変更後は再ログイン推奨です");
    mutate();
    } catch {
      // 2026-11-29 連続スイープ 0741 #4: 従来は try/finally のみで
      // catch が無く、通信失敗時に未処理 reject になり無言で失敗した。
      setMsg("プロフィールの保存に失敗しました");
    } finally {
      setSavingProfile(false);
    }
  };

  const handleAvatarFile = async (file: File) => {
    // 2026-11-29 連続スイープ 1541 #14: メモリに読む前にサイズ・種別を
    // チェックする（20MB超・非画像を拒否し、理由付きで伝える）。
    if (file.size > 20 * 1024 * 1024) {
      setMsg("画像は20MB以下のものを選択してください");
      return;
    }
    if (!file.type.startsWith("image/")) {
      setMsg("画像ファイルを選択してください");
      return;
    }
    // 2026-11-29 連続スイープ 1541 #1: 世代トークンで古い完了を無視する。
    // 2枚連続選択で先に選んだ方の完了が遅れて届いても、新しい選択を上書きしない。
    const gen = ++avatarUploadGenRef.current;
    setUploadingAvatar(true);
    try {
      const url = await compressImage(file, 1024, 0.92, "avatars");
      if (gen !== avatarUploadGenRef.current) return;
      setAvatarUrl(url);
    } catch (e) {
      if (gen !== avatarUploadGenRef.current) return;
      setMsg(e instanceof Error && e.message ? e.message : "アバター画像のアップロードに失敗しました");
    } finally {
      if (gen === avatarUploadGenRef.current) setUploadingAvatar(false);
    }
  };

  const handleBannerFile = async (file: File) => {
    // 2026-11-29 連続スイープ 1541 #14: メモリに読む前にサイズ・種別を
    // チェックする（20MB超・非画像を拒否し、理由付きで伝える）。
    if (file.size > 20 * 1024 * 1024) {
      setMsg("画像は20MB以下のものを選択してください");
      return;
    }
    if (!file.type.startsWith("image/")) {
      setMsg("画像ファイルを選択してください");
      return;
    }
    // 2026-11-29 連続スイープ 1541 #1: 世代トークンで古い完了を無視する。
    const gen = ++bannerUploadGenRef.current;
    setUploadingBanner(true);
    try {
      const url = await compressImage(file, 1600, 0.9, "posts");
      if (gen !== bannerUploadGenRef.current) return;
      setBannerUrl(url);
    } catch (e) {
      if (gen !== bannerUploadGenRef.current) return;
      setMsg(e instanceof Error && e.message ? e.message : "バナー画像のアップロードに失敗しました");
    } finally {
      if (gen === bannerUploadGenRef.current) setUploadingBanner(false);
    }
  };

  const handleAiMemoFile = async (file: File) => {
    // 2026-11-29 連続スイープ 1541 #15: file.text() の前に 1MB 超を拒否する。
    // 従来はファイル全体をメモリに読んでから 12,000 文字に切っていた。
    if (file.size > 1024 * 1024) {
      setMsg("AI向けデータのファイルは1MB以下のものを選択してください");
      return;
    }
    try {
      const text = (await file.text()).slice(0, 12000);
      setAiPersonaNotes((prev) => (prev ? `${prev}\n\n${text}`.slice(0, 12000) : text));
      setMsg("AI向けデータを読み込みました");
    } catch {
      // 2026-11-28 0741 #6: 従来は try/catch が無く、ファイル読込失敗で
      // 未処理 reject になっていた。
      setMsg("AI向けデータの読み込みに失敗しました");
    }
  };

  const saveAiProfile = async () => {
    // 2026-11-23 設定班 2341 #1: saveProfile と同じく me ガードを付ける。
    // 従来は /api/me 読込前でも保存でき、aiPersonaNotes が "" 初期化の
    // まま空で上書きされ、書いたメモが一発で消えていた。
    if (!me) {
      setMsg("プロフィール情報を読み込めていません。少し待ってからもう一度お試しください");
      return;
    }
    // 2026-11-29 連続スイープ 1541 #20: 保存中／連打ガード。従来は
    // ボタンが !me のときだけ無効で、ダブルクリックで PATCH が重複した。
    if (savingAi) return;
    // K3: 未編集なら送らない（他端末の変更を古いメモで巻き戻さない）。
    const sentAiNotes = aiPersonaNotes;
    if (sentAiNotes === (profileBaselineRef.current?.aiPersonaNotes ?? me.aiPersonaNotes ?? "")) {
      setMsg("変更はありません");
      return;
    }
    setSavingAi(true);
    try {
      const res = await fetch("/api/me", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ aiPersonaNotes: sentAiNotes }),
      });
      if (res.ok) {
        if (profileBaselineRef.current) profileBaselineRef.current.aiPersonaNotes = sentAiNotes;
        setMsg("AI向けデータを保存しました");
        mutate();
      } else {
        setMsg("AI向けデータの保存に失敗しました");
      }
    } catch {
      setMsg("AI向けデータの保存に失敗しました");
    } finally {
      setSavingAi(false);
    }
  };

  const toggleBadge = (id: string) => {
    setEquippedBadges((prev) => {
      if (prev.includes(id)) return prev.filter((b) => b !== id);
      if (prev.length >= MAX_EQUIPPED_BADGES) {
        setMsg(`バッジは同時に${MAX_EQUIPPED_BADGES}個まで装備できます`);
        return prev;
      }
      return [...prev, id];
    });
  };

  const applyAppearancePreview = (nextTheme: string, nextAccent: string) => {
    document.documentElement.className = nextTheme;
    // #RRGGBB 形式のときだけ --accent / --accent-soft に反映する
    // (任意文字列を CSS 変数に入れない)。
    if (isValidAccentColor(nextAccent)) {
      document.documentElement.style.setProperty("--accent", nextAccent);
      document.documentElement.style.setProperty("--accent-soft", `${nextAccent}22`);
    }
    try {
      sessionStorage.setItem("xcord:preview:theme", nextTheme);
      // 2026-12-13 連続スイープ 1541 #33: 不正な色はプレビューに
      // 書かない。残ると UiModeApplier がサーバーの色を適用できず、
      // 次アカウントの外観まで古いプレビューに固定された。
      if (isValidAccentColor(nextAccent)) sessionStorage.setItem("xcord:preview:accent", nextAccent);
      else sessionStorage.removeItem("xcord:preview:accent");
    } catch {}
    window.dispatchEvent(new Event("xcord:appearance-preview"));
  };

  const changeTheme = (nextTheme: string) => {
    setTheme(nextTheme);
    applyAppearancePreview(nextTheme, accentColor);
  };

  const changeAccentColor = (nextAccent: string) => {
    setAccentColor(nextAccent);
    applyAppearancePreview(theme, nextAccent);
  };

  // 2026-11-29 連続スイープ 1541 #2: 保存失敗時にプレビューキーを消し、
  // サーバーテーマを再適用する。残すと UiModeApplier が未保存テーマを
  // 適用し続け、永続 localStorage "theme" にまで書いてしまう。
  const clearAppearancePreviewAndReapplyServer = () => {
    try {
      sessionStorage.removeItem("xcord:preview:theme");
      sessionStorage.removeItem("xcord:preview:accent");
    } catch {}
    const serverTheme = meRef.current?.theme || "dark";
    const serverAccent = meRef.current?.accentColor || "#5865F2";
    setTheme(serverTheme);
    // 2026-12-12 連続スイープ 2341 #4: 入力途中の不正な色は消さない
    // (テーマ保存失敗で打ちかけの hex が巻き戻らないようにする)。
    if (isValidAccentColor(appearanceRef.current.accentColor)) setAccentColor(serverAccent);
    document.documentElement.className = serverTheme;
    if (isValidAccentColor(serverAccent)) {
      document.documentElement.style.setProperty("--accent", serverAccent);
      document.documentElement.style.setProperty("--accent-soft", `${serverAccent}22`);
    }
    window.dispatchEvent(new Event("xcord:appearance-preview"));
  };

  // 2026-11-27 AI-UI第3波 3-4 (D-U1): 外観は変更したら自動で保存する
  // (下の useEffect で 600ms デバウンス)。「外観を保存」ボタンは廃止。
  // 検証ロジックは従来の saveAppearance と同じ (#RRGGBB 検証。
  // 不正な場合はテーマだけ保存する)。
  const appearanceSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const persistAppearance = (nextTheme: string, nextAccent: string) => {
    applyAppearancePreview(nextTheme, nextAccent);
    // 2026-12-13 連続スイープ 1541 #44: PATCH を直列化する。並行送信
    // だと到着順逆転で古いテーマがサーバーに残り、再取得で巻き戻った。
    const seq = ++appearanceRequestSeqRef.current;
    const run = () => persistAppearanceNow(nextTheme, nextAccent, seq);
    appearanceChainRef.current = appearanceChainRef.current.then(run, run);
    return appearanceChainRef.current;
  };
  const persistAppearanceNow = async (nextTheme: string, nextAccent: string, seq: number) => {
    // 直列化待ちの間に古い PATCH の完了処理でプレビューが消えていたら、
    // 最新の要求分だけ再適用する。
    if (seq === appearanceRequestSeqRef.current) applyAppearancePreview(nextTheme, nextAccent);
    // 2026-11-30 連続スイープ 2341 #29: 世代カウンタで古い PATCH の完了を
    // 無視する。デバウンス中の PATCH と新しい変更が並走し、遅い古い方が
    // あと勝ちで新しいテーマを上書きするのを防ぐ。
    const gen = seq;
    appearanceGenRef.current = seq;
    // 2026-11-22 2341 #6: アクセントカラーの形式を保存前に検証する。
    // 従来は不正な値だとサーバーが 400 を返し、テーマ変更ごと失われていた。
    // 不正な場合はテーマだけ保存し、その旨を伝える。
    const accentOk = isValidAccentColor(nextAccent);
    // 2026-12-12 連続スイープ 2341 #4: 不正な色だけでテーマもサーバー値と
    // 同じなら PATCH を送らない。従来はテーマだけの PATCH → mutate 再取得
    // → effect 再実行の循環で約30回送り続け 429 になった。
    if (!accentOk && nextTheme === (meRef.current?.theme || "dark")) {
      // #33: 早期 return 時もプレビューを消す（残すと次アカウントの
      // 外観まで固定される）。入力途中の不正な色自体は消さない。
      try {
        sessionStorage.removeItem("xcord:preview:theme");
        sessionStorage.removeItem("xcord:preview:accent");
      } catch {}
      window.dispatchEvent(new Event("xcord:appearance-preview"));
      return;
    }
    try {
      // #44: 直列化キューがハングした PATCH で永久に止まらないよう
      // 15秒で打ち切る。
      const controller = new AbortController();
      const abortTimer = setTimeout(() => controller.abort(), 15000);
      const res = await fetch("/api/me", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(accentOk ? { theme: nextTheme, accentColor: nextAccent } : { theme: nextTheme }),
        signal: controller.signal,
      }).finally(() => clearTimeout(abortTimer));
      if (gen !== appearanceRequestSeqRef.current) return;
      if (res.ok) {
        try {
          sessionStorage.removeItem("xcord:preview:theme");
          sessionStorage.removeItem("xcord:preview:accent");
        } catch {}
        // 成功時はメッセージを出さない (変更のたびに表示がうるさいため)。
        // アクセント無効のときだけ従来どおり伝える。
        if (!accentOk) setMsg("テーマを保存しました（アクセントカラーは #RRGGBB 形式で入力してください）");
        mutate();
      } else {
        setMsg("外観の保存に失敗しました");
        clearAppearancePreviewAndReapplyServer();
      }
    } catch {
      // 2026-11-28 0741 #3: 従来は try/catch が無く、通信失敗時に
      // 未処理 reject になっていた。デバウンス呼び出し (void) のため
      // 呼び出し側でも拾えない。
      if (gen !== appearanceRequestSeqRef.current) return;
      setMsg("外観の保存に失敗しました");
      clearAppearancePreviewAndReapplyServer();
    }
  };
  // D-U1: テーマ／アクセント変更を 600ms デバウンスして自動 PATCH する。
  // me 読込前 (formInitializedRef が false) は保存しない。読込前に初期値
  // "dark" / "#5865F2" を送るとサーバー値を上書きする恐れがあるため
  // (saveProfile の me ガードと同じ理由)。サーバー値と同一の場合は送らない。
  useEffect(() => {
    if (!formInitializedRef.current || !me) return;
    // 2026-12-12 連続スイープ 2341 #4: 不正なアクセント色は自動保存の
    // 対象から外す。有効な色の差分、またはテーマの差分があるときだけ
    // 保存する (不正な色のまま止まっても再取得→再PATCH が循環しない)。
    const themeDiff = theme !== (me.theme || "dark");
    const accentDiff = isValidAccentColor(accentColor) && accentColor !== (me.accentColor || "#5865F2");
    if (!themeDiff && !accentDiff) {
      // #33: サーバー値と同一／不正な色だけのときは、残っている
      // プレビュー（前アカウント分含む）を消してサーバー値を適用する。
      try {
        if (sessionStorage.getItem("xcord:preview:theme") || sessionStorage.getItem("xcord:preview:accent")) {
          sessionStorage.removeItem("xcord:preview:theme");
          sessionStorage.removeItem("xcord:preview:accent");
          window.dispatchEvent(new Event("xcord:appearance-preview"));
        }
      } catch {}
      return;
    }
    if (appearanceSaveTimerRef.current) clearTimeout(appearanceSaveTimerRef.current);
    appearancePendingRef.current = { theme, accent: accentColor };
    appearanceSaveTimerRef.current = setTimeout(() => {
      appearancePendingRef.current = null;
      void persistAppearance(theme, accentColor);
    }, 600);
    return () => {
      if (appearanceSaveTimerRef.current) clearTimeout(appearanceSaveTimerRef.current);
    };
  }, [theme, accentColor, me]);

  // 2026-11-30 連続スイープ 2341 #8: アンマウント時に UI モード変更の
  // リロードタイマーをクリアする。従来はクリアがなく、モード変更から
  // 800ms 以内に別ページへ移動すると移動先がフルリロードされた。
  useEffect(() => {
    return () => {
      if (uiModeReloadTimerRef.current) {
        clearTimeout(uiModeReloadTimerRef.current);
        uiModeReloadTimerRef.current = null;
      }
    };
  }, []);

  // 2026-11-29 連続スイープ 1541 #2: アンマウント時に保留中のデバウンス
  // 保存をフラッシュする。従来は effect クリーンアップでタイマーを破棄する
  // だけだったため、変更後 600ms 以内の離脱で保存が黙って消えていた。
  useEffect(() => {
    return () => {
      if (appearanceSaveTimerRef.current) clearTimeout(appearanceSaveTimerRef.current);
      const pending = appearancePendingRef.current;
      appearancePendingRef.current = null;
      if (pending && formInitializedRef.current && meRef.current) {
        const serverTheme = meRef.current.theme || "dark";
        const serverAccent = meRef.current.accentColor || "#5865F2";
        // 2341 #4: 不正な色だけの差分ではフラッシュしない (effect と同じ)。
        if (pending.theme !== serverTheme || (isValidAccentColor(pending.accent) && pending.accent !== serverAccent)) {
          void persistAppearance(pending.theme, pending.accent);
        }
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const saveUiMode = async (mode: string) => {
    // 2026-12-17 日次 #20: 現在選択中のモード再タップでは何もしない
    // (従来は再保存＋リロードが走った)。
    if (mode === uiMode) return;
    // #5: 切替後のリロードで未保存編集が失われるため確認する。
    if (!confirmUnsavedLeave()) return;
    // 2026-11-29 連続スイープ 1541 #9: 保存中ガード（state＋refの二重）。
    // 2つのモードを素早く押すと PATCH が2発飛び、先のリロードが後の
    // PATCH を中断しうるため、保存中は受け付けずリロードも最大1回だけにする。
    if (savingUiModeRef.current) return;
    const prev = uiMode;
    setUiMode(mode);
    savingUiModeRef.current = true;
    setSavingUiMode(true);
    try {
      const res = await fetch("/api/me", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ uiMode: mode }),
      });
      if (res.ok) {
        setMsg("UIモードを変更しました。反映のため画面をリロードします");
        mutate();
        if (!uiModeReloadTimerRef.current) {
          uiModeReloadTimerRef.current = setTimeout(() => {
            unsavedLeavingRef.current = true;
            location.reload();
          }, 800);
        }
      } else {
        setUiMode(prev);
        setMsg("表示モードの変更に失敗しました");
      }
    } catch {
      setUiMode(prev);
      setMsg("表示モードの変更に失敗しました");
    } finally {
      savingUiModeRef.current = false;
      setSavingUiMode(false);
    }
  };

  const patchPrivacy = async (patch: { isPrivate?: boolean; hideOnlineStatus?: boolean; hideActivity?: boolean }, successMessage: string) => {
    // 2026-11-29 連続スイープ 1541 #9: 連打ガード。togglePrivate からの
    // fire-and-forget 連打でも PATCH は1本だけにする。
    if (privacySavingRef.current) {
      // 2026-12-13 連続スイープ 1541 #41: 無言で捨てず伝える
      // （鍵解除の確認後に何も起きないように見えた）。
      setMsg("別の設定を保存中です。少し待ってからもう一度お試しください");
      return;
    }
    privacySavingRef.current = true;
    setPrivacySaving(true);
    try {
      const res = await fetch("/api/me", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      if (res.ok) {
        if (typeof patch.isPrivate === "boolean") setIsPrivate(patch.isPrivate);
        if (typeof patch.hideOnlineStatus === "boolean") {
          setHideOnlineStatus(patch.hideOnlineStatus);
          window.dispatchEvent(new CustomEvent("presence:visibility-changed", { detail: { hidden: patch.hideOnlineStatus } }));
        }
        if (typeof patch.hideActivity === "boolean") {
          // 2026-12-10 連続スイープ 1541 #1: サーバー保存と同時にこの端末の
          // 送信ゲートも切り替える (ON なら即 [] を送って表示を消す)。
          setHideActivity(patch.hideActivity);
          setActivityHidden(patch.hideActivity);
        }
        setMsg(successMessage);
        mutate();
      } else {
        setMsg("設定の変更に失敗しました");
      }
    } catch {
      setMsg("設定の変更に失敗しました");
    } finally {
      privacySavingRef.current = false;
      setPrivacySaving(false);
    }
  };

  // 2026-11-26 日次 #3: 鍵解除時は保留中のフォロー申請が全件自動承認される
  // （サーバー側の仕様）。申請が 1 件でもある場合は件数を出して確認する。
  // 0 件なら確認なしでそのまま解除する。SWR の件数がまだ読めていない場合は
  // 直接 API から件数を取り直す。
  const togglePrivate = async () => {
    // 2026-11-30 連続スイープ 2341 #11: 先頭で in-flight ガードを立てる。
    // 従来は privacySaving が patchPrivacy() 内でしか立たず、申請件数
    // フェッチ中のダブルクリックで fetch と confirm() が2重に走った。
    if (togglePrivateInFlightRef.current) return;
    togglePrivateInFlightRef.current = true;
    // #41: 申請件数の取得・確認ダイアログの間もプライバシー系
    // スイッチを無効化する。従来はこの間に他スイッチを押すと
    // patchPrivacy が先行し、確認後の鍵解除が無言で捨てられた。
    setPrivacySaving(true);
    try {
    if (!isPrivate) {
      await patchPrivacy({ isPrivate: true }, "鍵アカウントを有効化しました");
      return;
    }
    // 2026-12-13 連続スイープ 2341 #7: SWR キャッシュの古い件数
    // (total=0) で確認を省略しない。解除直前に必ず再取得する。
    let pending = -1;
    {
      // 2026-11-28 0741 #2: 申請数が確定できないときは解除を中断する
      // (フェイルクローズ)。従来は pending=0 として無言で確認を
      // スキップし、鍵解除が即実行されていた。
      try {
        const r = await fetch("/api/follow-requests", { cache: "no-store" });
        if (!r.ok) {
          setMsg("フォロー申請の件数を確認できませんでした。通信状態を確認してからもう一度お試しください");
          return;
        }
        const d = await r.json().catch(() => null);
        // 2026-12-09 連続スイープ 1541 #5: API は {items, total} を返す。
        // total が無ければ旧配列の length で代用する。
        if (typeof d?.total === "number") pending = d.total;
        else if (Array.isArray(d)) pending = d.length;
        else {
          setMsg("フォロー申請の件数を確認できませんでした。通信状態を確認してからもう一度お試しください");
          return;
        }
      } catch {
        setMsg("フォロー申請の件数を確認できませんでした。通信状態を確認してからもう一度お試しください");
        return;
      }
    }
    if (pending > 0 && !confirm(`鍵アカウントを解除すると、保留中のフォロー申請 ${pending} 件がすべて承認され、申請中の全員がフォロワーになります。解除しますか？`)) return;
    await patchPrivacy({ isPrivate: false }, "鍵アカウントを解除しました");
    } finally {
      togglePrivateInFlightRef.current = false;
      setPrivacySaving(false);
    }
  };

  const changePassword = async () => {
    // 2026-12-10 連続スイープ 0741 #8: 現在のパスワードが空のまま送ると
    // サーバーは bcrypt.compare("", hash) → false で「現在のパスワードが
    // 違います」を返し、何が悪いか分からなかった。送る前に検査する。
    if (!passwordCurrentPassword.trim()) {
      setMsg("現在のパスワードを入力してください");
      return;
    }
    if (newPassword !== newPassword2) {
      setMsg("新パスワードが一致しません");
      return;
    }
    // 2026-12-07 blitz C1 (2341 #10): サーバーは passwordSchema (min 8・
    // max 128) を強制するため、クライアント検査も 8 文字に合わせる。
    // 従来は 6 文字検査で、6〜7 文字はクライアントを通ってからサーバーで
    // 400 になる二度手間だった。
    if (newPassword.length < 8) {
      setMsg("8文字以上必要です");
      return;
    }
    // 2026-12-17 日次 #20: 72バイト上限も送る前に検査する
    // (サーバー passwordSchema と同じ。日本語等は1文字で複数バイト)。
    if (new TextEncoder().encode(newPassword).length > 72) {
      setMsg("パスワードは72バイト以内で入力してください（日本語などは1文字で複数バイトになります）");
      return;
    }
    // 2026-12-10 日次 #4: 現在のパスワードと同じ新パスワードは送らない。
    // サーバー側でも 400 にする（/api/me）。通ると実質無変更なのに
    // 他端末が全てログアウトし、変更枠も1回消費する。
    if (newPassword === passwordCurrentPassword) {
      setMsg("新しいパスワードが現在のものと同じです");
      return;
    }
    if (changingPassword) return;
    setChangingPassword(true);
    try {
      const res = await fetch("/api/me", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ currentPassword: passwordCurrentPassword, newPassword }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) setMsg(data.error || "変更失敗");
      else {
        // 2026-12-14 連続スイープ 2341 #1: パスワード変更で全端末の
        // プッシュ購読が削除されるため、現端末の購読だけ再登録する
        // (ローカル購読が無い端末では何もしない)。
        await import("@/lib/pushClient")
          .then((m) => m.transferPushToCurrentUser())
          .catch(() => false);
        // 2026-12-15 連続スイープ 0741 #5: サーバーは変更時に未使用
        // 復旧コードと切替トークンを全削除するため、表示中の復旧
        // コードを消し、切替トークンを再発行する。従来は失効済み
        // コードが有効表示のまま残り、それを頼って削除すると復旧
        // 不能になった。
        setRecoveryCode(null);
        setRecoveryCodeExpiresAt(null);
        const reissued = me?.username
          ? await reissueSwitchTokenAfterCredentialChange({ username: me.username, displayName: me.displayName, avatarUrl: me.avatarUrl }).catch(() => false)
          : false;
        setSavedAccounts(readSavedAccounts());
        setMsg(
          reissued
            ? "パスワードを変更しました。発行済みの復旧コードは失効したため、必要なら再発行してください"
            : "パスワードを変更しました。発行済みの復旧コードは失効しました。切替トークンの再発行に失敗したため、次回の切り替えではパスワード入力が必要な場合があります"
        );
        setPasswordCurrentPassword("");
        setNewPassword("");
        setNewPassword2("");
      }
    } catch {
      // 2026-11-29 連続スイープ 0741 #5: 従来は try/finally のみで
      // catch が無く、通信失敗時に未処理 reject になり無言で失敗した。
      setMsg("パスワードの変更に失敗しました");
    } finally {
      setChangingPassword(false);
    }
  };

  const toggleNotifyPref = async (key: keyof typeof notifyPrefs) => {
    // 2026-11-29 連続スイープ 1541 #8: キー単位の in-flight ガード。
    // ダブルクリックで逆値の PATCH が2発飛ぶのを防ぐ。
    if (notifyInFlightRef.current.has(key)) return;
    const prev = notifyPrefs[key];
    const next = { ...notifyPrefs, [key]: !prev };
    setNotifyPrefs(next);
    notifyInFlightRef.current.add(key);
    try {
      const res = await fetch("/api/me", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ [key]: next[key] }),
      });
      if (!res.ok) {
        // 2026-11-29 連続スイープ 1541 #8: 関数型ロールバック。従来の
        // スナップショット式は、その間にトグルした別キーまで巻き戻していた。
        setNotifyPrefs((p) => ({ ...p, [key]: prev }));
        setMsg("通知設定の変更に失敗しました");
      }
    } catch {
      setNotifyPrefs((p) => ({ ...p, [key]: prev }));
      setMsg("通知設定の変更に失敗しました");
    } finally {
      notifyInFlightRef.current.delete(key);
    }
  };

  const toggleNotifyBanner = async () => {
    // 2026-11-29 連続スイープ 1541 #8: toggleNotifyPref と同型の連打ガード。
    if (notifyBannerInFlightRef.current) return;
    const prev = notifyBanner;
    const next = !prev;
    setNotifyBanner(next);
    notifyBannerInFlightRef.current = true;
    try {
      const res = await fetch("/api/me", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ notifyBanner: next }),
      });
      if (!res.ok) {
        setNotifyBanner(prev);
        setMsg("通知設定の変更に失敗しました");
      } else {
        // 2026-12-09 連続スイープ 1541 #8: サーバーコンポーネント経由の
        // RealtimeConnector の notifyBanner prop を更新するため、レイアウトを
        // 再取得する。従来は PATCH だけで、既にマウント済みの
        // RealtimeConnector は古い値のままで、切替がリロードまで反映されなかった。
        router.refresh();
      }
    } catch {
      setNotifyBanner(prev);
      setMsg("通知設定の変更に失敗しました");
    } finally {
      notifyBannerInFlightRef.current = false;
    }
  };

  const changeSensitiveVisibility = async (next: "show" | "blur" | "hide") => {
    // 2026-11-29 連続スイープ 1541 #8: toggleNotifyPref と同型の連打ガード。
    if (sensitiveInFlightRef.current) return;
    const prev = sensitiveVisibility;
    setSensitiveVisibility(next);
    sensitiveInFlightRef.current = true;
    try {
      const res = await fetch("/api/me", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sensitiveVisibility: next }),
      });
      if (!res.ok) {
        setSensitiveVisibility(prev);
        setMsg("センシティブ表示設定の変更に失敗しました");
      }
    } catch {
      setSensitiveVisibility(prev);
      setMsg("センシティブ表示設定の変更に失敗しました");
    } finally {
      sensitiveInFlightRef.current = false;
    }
  };

  const forgetSavedAccount = (username: string) => {
    // 2026-12-07 blitz C1 (2341 #5): 削除前に確認する。LoginForm・
    // AccountSwitcher と同じ文言。従来は確認なしで removeSavedAccount を
    // 直接呼び、誤タップ1回でサーバー側の切替トークンまで revoke されて
    // ワンタップ切り替えが恒久的に消えた (日次 #13 の修正がこの呼び出し元
    // だけ漏れていた)。同ファイルの他の破壊的操作 (復旧コード再発行・
    // アカウント削除・端末ログアウト) はすべて confirm 付き。
    if (!window.confirm("保存済みアカウントを削除しますか？次回からパスワード入力が必要になります。")) return;
    // #31: 現在アカウントならセッション中は再保存しないフラグを立てる。
    if (me?.username && username.toLowerCase() === String(me.username).toLowerCase()) {
      forgottenCurrentRef.current.add(username.toLowerCase());
    }
    // 2026-11-29 連続スイープ 1541 #7: write 失敗（容量超過等）でも
    // 未処理 reject にならないよう成否を見て、行が残る場合は伝える。
    void removeSavedAccount(username).then((ok) => {
      setSavedAccounts(readSavedAccounts());
      if (!ok) setMsg("端末からの削除に失敗しました。ストレージを確認してからもう一度お試しください");
    });
    if (switchUsername === username) setSwitchUsername("");
  };

  // パスワード付き切り替えは savedAccounts.ts の共通関数に寄せる
  // （signIn＋切替トークン発行）。403（別端末）でワンタップ切り替えが
  // できなかった場合の再紐付け導線でもある。
  const switchAccount = async () => {
    if (!switchUsername.trim() || !switchPassword) {
      setMsg("切り替えるアカウント名とパスワードを入力してください");
      return;
    }
    // 2026-12-17 日次 #20: 現在のアカウントへの切替は実行しない。
    if (me?.username && switchUsername.trim().toLowerCase() === String(me.username).toLowerCase()) {
      setMsg("現在ログイン中のアカウントです");
      return;
    }
    // #5: 切替で未保存編集が失われるため確認する。
    if (!confirmUnsavedLeave()) return;
    setSwitchLoading(true);
    try {
      const result = await switchAccountWithPassword(switchUsername.trim(), switchPassword);
      if (!result.ok) {
        setMsg(result.error || "アカウント切り替えに失敗しました");
        return;
      }
    } catch {
      // 2026-11-29 連続スイープ 0741 #3: 通信失敗時に未処理 reject で
      // ボタンが「切り替え中...」のまま固まっていた。finally で必ず戻す。
      setMsg("アカウント切り替えに失敗しました。通信状態を確認してからもう一度お試しください");
      return;
    } finally {
      setSwitchLoading(false);
    }
    setMsg("アカウントを切り替えました");
    setSwitchPassword("");
    unsavedLeavingRef.current = true;
    location.href = "/home";
  };

  const quickSwitchAccount = async (accountUsername: string) => {
    // 2026-12-17 日次 #20: 現在のアカウント再タップでは切替を実行しない。
    if (me?.username && accountUsername.toLowerCase() === String(me.username).toLowerCase()) return;
    // #5: 切替で未保存編集が失われるため確認する。
    if (!confirmUnsavedLeave()) return;
    // 2026-11-29 連続スイープ 1541 #10: 実行中は2回目の切替を始めない。
    if (quickSwitchUsername) return;
    setQuickSwitchUsername(accountUsername);
    const result = await activateSavedAccount(accountUsername);
    if (!result.ok) {
      setQuickSwitchUsername("");
      // 401（期限切れ）と 403（別端末）でメッセージを出し分ける。
      // 403 はトークンを破棄していないため、パスワードでログインし直せば
      // この端末に再紐付けできる。
      if (result.status === 403 || result.kind === "other-device") {
        setMsg("別端末のため切り替えできません。パスワードでログインするとこの端末に紐付けられます");
      } else if (result.status === 401 || result.kind === "expired") {
        setMsg("切り替えトークンの期限が切れました。パスワードを入力してください");
      } else {
        setMsg(result.error || "切り替えに失敗しました。パスワードを入力してください");
      }
      setSwitchUsername(accountUsername);
      setSavedAccounts(readSavedAccounts());
      return;
    }
    unsavedLeavingRef.current = true;
    location.href = "/home";
  };

  // 現在のアカウントの切替トークンが未発行の場合の再発行ボタン用。
  // 他アカウントのトークンはそのアカウントのセッションが無いと発行できないため、
  // 再発行ボタンは現在のアカウントの行にだけ出す。
  const reissueToken = async (accountUsername: string) => {
    if (reissuingUsername === accountUsername) return;
    setReissuingUsername(accountUsername);
    // 2026-11-29 連続スイープ 1541 #16: クールダウン中は「失敗」ではなく
    // 待つよう伝える（カウントダウン付きでボタンを無効化する）。
    const result = await ensureSwitchTokenDetailed({ username: accountUsername, displayName: me?.displayName, avatarUrl: me?.avatarUrl });
    setReissuingUsername("");
    setSavedAccounts(readSavedAccounts());
    if (result.ok) {
      setReissueCooldownUntil(0);
      setMsg("切り替えトークンを再発行しました");
    } else if (result.cooldown) {
      const sec = Math.max(1, Math.ceil((result.retryAfterMs ?? 0) / 1000));
      setReissueCooldownUsername(accountUsername);
      setReissueCooldownUntil(Date.now() + (result.retryAfterMs ?? 0));
      setMsg(`切り替えトークンの再発行はしばらく待ってからお試しください（あと約${sec}秒）`);
    } else {
      setMsg("トークンの再発行に失敗しました。パスワードでログインし直してください");
    }
  };

  // #48: BGM 曲リストの表示分（選択中の曲は範囲外でも出す）。
  const bgmSongList = bgmArtist === "all" ? playableMusicSongs() : getMusicSongsByArtist(bgmArtist).filter(isMusicSongPlayable);
  const visibleBgmSongs = (() => {
    const head = bgmSongList.slice(0, bgmVisibleCount);
    const selected = bgmSongList.find((s) => s.id === bgmSong);
    return selected && !head.some((s) => s.id === selected.id) ? [...head, selected] : head;
  })();

  // 2026-12-17 日次 #5: baseline (初期化時スナップショット) との比較で
  // 未保存判定する。プロフィール保存で送る項目＋ユーザー名が対象。
  // AIデータは別保存のため分けて数える。baseline 未設定 (読込前) は
  // 未保存扱いしない。アバター/バナー読込中も離脱で失われるため含める。
  const dirtyBase = profileBaselineRef.current;
  const profileDirty = !!dirtyBase && (
    displayName !== dirtyBase.displayName ||
    bio !== dirtyBase.bio ||
    profileLocation !== dirtyBase.location ||
    website !== dirtyBase.website ||
    birthday !== dirtyBase.birthday ||
    avatarUrl !== dirtyBase.avatarUrl ||
    bannerUrl !== dirtyBase.bannerUrl ||
    normalizeSocialHandle(xHandle) !== dirtyBase.xHandle ||
    normalizeSocialHandle(instagramHandle) !== dirtyBase.instagramHandle ||
    username !== dirtyBase.username ||
    customStatus !== dirtyBase.customStatus ||
    avatarDecoration !== dirtyBase.avatarDecoration ||
    JSON.stringify(equippedBadges) !== JSON.stringify(dirtyBase.badges || [])
  );
  const aiDirty = !!dirtyBase && aiPersonaNotes !== dirtyBase.aiPersonaNotes;
  const unsaved = profileDirty || aiDirty || uploadingAvatar || uploadingBanner;
  unsavedRef.current = unsaved;
  // #5: リロード・タブを閉じる・外部遷移は beforeunload で確認する。
  useEffect(() => {
    if (!unsaved) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      // 確認済みの離脱 (UIモード切替のリロード・アカウント切替) では
      // 二重に確認しない。
      if (unsavedLeavingRef.current) return;
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [unsaved]);
  // #5: ブラウザの戻る対策。未保存になった時点で同一URLのガード履歴を
  // 1件積み、戻るでガードを越えたら確認する。キャンセル時はガードを
  // 積み直して留まり、OK 時はもう1回戻って実際に離れる (タブ履歴が
  // 残って設定画面内に留まった場合はガードを積み直す)。
  useEffect(() => {
    if (unsaved && !unsavedGuardRef.current) {
      try {
        window.history.pushState({ ...(window.history.state || {}), __xcordUnsavedGuard: true }, "", window.location.href);
        unsavedGuardRef.current = true;
      } catch {}
    } else if (!unsaved && unsavedGuardRef.current) {
      unsavedGuardRef.current = false;
      // 保存で未保存が解消し、現在位置がガード履歴そのものなら取り除く
      // (戻るを1回余分に押す必要をなくす)。タブ履歴の下にある場合は
      // 触らない (越えた時点では未保存でないため素通りする)。
      try {
        if ((window.history.state as any)?.__xcordUnsavedGuard) window.history.back();
      } catch {}
    }
  }, [unsaved]);
  useEffect(() => {
    const onPopState = () => {
      if (!unsavedRef.current || unsavedLeavingRef.current) return;
      // ガード履歴自体に戻っただけ (タブ履歴からの戻り) は設定画面内。
      if ((window.history.state as any)?.__xcordUnsavedGuard) return;
      if (confirmUnsavedLeave()) {
        unsavedLeavingRef.current = true;
        unsavedGuardRef.current = false;
        window.history.back();
        window.setTimeout(() => {
          unsavedLeavingRef.current = false;
          if (window.location.pathname === "/settings" && unsavedRef.current && !unsavedGuardRef.current) {
            try {
              window.history.pushState({ ...(window.history.state || {}), __xcordUnsavedGuard: true }, "", window.location.href);
              unsavedGuardRef.current = true;
            } catch {}
          }
        }, 300);
      } else {
        try {
          window.history.pushState({ ...(window.history.state || {}), __xcordUnsavedGuard: true }, "", window.location.href);
          unsavedGuardRef.current = true;
        } catch {}
      }
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 2341 #1: me の再検証が成功するまでは設定画面を出さない
  // (旧アカウントの表示・保存・削除カードの誤作用を防ぐ)。
  // 失敗時は無期限に旧フォームを出さず、再試行を促す。
  if (!me || meValidatedId !== me.id) {
    return (
      <div className="flex-1 flex items-center justify-center p-6 text-muted">
        {meError ? (
          <span>
            設定の読み込みに失敗しました
            <button className="underline ml-2" onClick={() => mutate()}>再読み込み</button>
          </span>
        ) : sessionStatus === "unauthenticated" ? (
          <Link href="/login" className="underline">ログインしてください</Link>
        ) : (
          "読み込み中…"
        )}
      </div>
    );
  }

  return (
    <div className="settings-page-shell">
      {/* 2026-12-10 連続スイープ 0741 #4: ?tab= 同期（SettingsTabSync）。
          設定画面にいるまま /settings?tab=privacy 等へクライアント遷移
          してもタブが切り替わる。useSearchParams のため Suspense で包む。 */}
      <Suspense fallback={null}>
        <SettingsTabSync onTab={setTab} />
      </Suspense>
      <aside className="settings-page-sidebar">
        <div className="settings-page-sidebar-title">ユーザー設定</div>
        <input type="search" className="input mb-3 w-full" placeholder="設定を検索" aria-label="設定を検索"
          value={tabQuery} onChange={(e) => setTabQuery(e.target.value)} />
        {noTabHit && <p className="text-xs text-muted px-2" role="status">一致する設定がありません</p>}
        <div className="settings-page-sidebar-group">
          {["profile", "appearance", "uimode", "password", "trash"].some(tabHit) && <div className="settings-page-sidebar-label">アカウント</div>}
          <TabBtn hidden={!tabHit("profile")} active={tab === "profile"} onClick={() => goTab("profile")}>プロフィール</TabBtn>
          <TabBtn hidden={!tabHit("appearance")} active={tab === "appearance"} onClick={() => goTab("appearance")}>外観・テーマ</TabBtn>
          <TabBtn hidden={!tabHit("uimode")} active={tab === "uimode"} onClick={() => goTab("uimode")}>UIモード</TabBtn>
          <TabBtn hidden={!tabHit("password")} active={tab === "password"} onClick={() => goTab("password")}>パスワード</TabBtn>
          <TabBtn hidden={!tabHit("trash")} active={tab === "trash"} onClick={() => goTab("trash")}>ゴミ箱</TabBtn>
        </div>
        <div className="settings-page-sidebar-group">
          {["notifications", "privacy", "voice", "devices", "accounts", "ai", "support"].some(tabHit) && <div className="settings-page-sidebar-label">アプリ設定</div>}
          <TabBtn hidden={!tabHit("notifications")} active={tab === "notifications"} onClick={() => goTab("notifications")}>通知</TabBtn>
          <TabBtn hidden={!tabHit("privacy")} active={tab === "privacy"} onClick={() => goTab("privacy")}>プライバシー</TabBtn>
          <TabBtn hidden={!tabHit("voice")} active={tab === "voice"} onClick={() => goTab("voice")}>音声・ビデオ</TabBtn>
          <TabBtn hidden={!tabHit("devices")} active={tab === "devices"} onClick={() => goTab("devices")}>端末</TabBtn>
          <TabBtn hidden={!tabHit("accounts")} active={tab === "accounts"} onClick={() => goTab("accounts")}>アカウント管理</TabBtn>
          <TabBtn hidden={!tabHit("ai")} active={tab === "ai"} onClick={() => goTab("ai")}>AIデータ</TabBtn>
          <TabBtn hidden={!tabHit("support")} active={tab === "support"} onClick={() => goTab("support")}>サポート</TabBtn>
        </div>
      </aside>
      <section ref={mainScrollRef} className="settings-page-main">
        <div className="settings-page-main-inner">
          {/* S-MOB1: 幅900px以下ではサイドバーが非表示になるため、ここに
              モバイル用タブバーを置く（.settings-mobile-tabs は
              globals.css で900px以下のときだけ display:flex になる）。
              以前はこの要素自体が存在せず、モバイルではプロフィールタブ
              しか開けなかった。
              2026-11-27 AI-UI第2波 2-5 (6-12 / D-U8): モバイルは本家Xと
              同じ縦リストにする。globals.css は触れないため、下の <style>
              でこの画面だけ上書きする（.settings-mobile-tabs-vertical を
              併せ持つ nav にだけ効く。デスクトップの左ナビは無変更）。 */}
          <style>{`@media (max-width: 900px) {
  .settings-mobile-tabs.settings-mobile-tabs-vertical { flex-direction: column; overflow-x: visible; overflow-y: visible; gap: 2px; }
  .settings-mobile-tabs.settings-mobile-tabs-vertical .settings-tab { flex: 1 1 auto; width: 100%; text-align: left; border-bottom-width: 0; border-left: 2px solid transparent; }
  .settings-mobile-tabs.settings-mobile-tabs-vertical .settings-tab.is-active { border-left-color: var(--accent); }
}`}</style>
          <nav className="settings-mobile-tabs settings-mobile-tabs-vertical" aria-label="設定タブ">
            <input type="search" className="input w-full" placeholder="設定を検索" aria-label="設定を検索"
              value={tabQuery} onChange={(e) => setTabQuery(e.target.value)} />
            {noTabHit && <p className="text-xs text-muted px-2" role="status">一致する設定がありません</p>}
            <TabBtn hidden={!tabHit("profile")} active={tab === "profile"} onClick={() => goTab("profile")}>プロフィール</TabBtn>
            <TabBtn hidden={!tabHit("appearance")} active={tab === "appearance"} onClick={() => goTab("appearance")}>外観・テーマ</TabBtn>
            <TabBtn hidden={!tabHit("uimode")} active={tab === "uimode"} onClick={() => goTab("uimode")}>UIモード</TabBtn>
            <TabBtn hidden={!tabHit("password")} active={tab === "password"} onClick={() => goTab("password")}>パスワード</TabBtn>
            <TabBtn hidden={!tabHit("trash")} active={tab === "trash"} onClick={() => goTab("trash")}>ゴミ箱</TabBtn>
            <TabBtn hidden={!tabHit("notifications")} active={tab === "notifications"} onClick={() => goTab("notifications")}>通知</TabBtn>
            <TabBtn hidden={!tabHit("privacy")} active={tab === "privacy"} onClick={() => goTab("privacy")}>プライバシー</TabBtn>
            <TabBtn hidden={!tabHit("voice")} active={tab === "voice"} onClick={() => goTab("voice")}>音声・ビデオ</TabBtn>
            <TabBtn hidden={!tabHit("devices")} active={tab === "devices"} onClick={() => goTab("devices")}>端末</TabBtn>
            <TabBtn hidden={!tabHit("accounts")} active={tab === "accounts"} onClick={() => goTab("accounts")}>アカウント管理</TabBtn>
            <TabBtn hidden={!tabHit("ai")} active={tab === "ai"} onClick={() => goTab("ai")}>AIデータ</TabBtn>
            <TabBtn hidden={!tabHit("support")} active={tab === "support"} onClick={() => goTab("support")}>サポート</TabBtn>
          </nav>
          <div className="settings-page-title-row">
            <div>
              {/* 2026-11-27 AI-UI第2波 2-5 (6-11): 本家Xと同じく見出しは「設定」だけにする。キッカー「Xcord」を削除。 */}
              <h1 className="text-2xl md:text-3xl font-black tracking-tight">設定</h1>
              {/* 2026-12-17 日次 #5: 未保存の変更があることを常時表示する
                  (別タブにいても分かるよう見出し下に出す)。 */}
              {unsaved && <div className="text-xs mt-1" style={{ color: "#d97706" }} role="status">未保存の変更があります</div>}
            </div>
            <Link href="/home" className="settings-back-btn" aria-label="設定を閉じる">
              <span>ESC</span>
              <span>×</span>
            </Link>
          </div>
          {/* 2026-12-10 日次 #11: トーストは sticky にする。従来はタブ内容の
              先頭に1回だけ描かれ、フォーム下部から保存すると画面外に出て
              8秒で消える前に見えなかった。スクロール可能な
              .settings-page-main の中で sticky top-0 にして常に表示する。 */}
          {msg && <div className="settings-toast mb-4 sticky top-0 z-10">{msg}</div>}

          {tab === "profile" && (
        <div className="card space-y-4">
          <div className="overflow-hidden rounded-3xl border border-app bg-tertiary/40">
            {/* 2026-11-27 AI-UI第2波 2-5 (5-7): 未設定時は本家Xと同じ無地グレー。画像がある場合は従来どおり表示する。 */}
            <div className={`h-36 ${bannerUrl && isAllowedPostImageUrl(bannerUrl) ? "bg-tertiary" : "bg-tertiary"}`} style={{ backgroundImage: bannerUrl && isAllowedPostImageUrl(bannerUrl) ? cssBackgroundUrl(bannerUrl) : undefined, backgroundSize: "cover", backgroundPosition: "center" }} />
            <div className="px-4 pb-4">
              <div className="flex items-end gap-3 -mt-8">
                <div className="relative w-16 h-16 shrink-0">
                  {avatarDecoration && <span aria-hidden className={`avatar-deco avatar-deco-${avatarDecoration}`} />}
                  <div className="relative w-16 h-16 rounded-full accent-bg border-4 border-primary flex items-center justify-center text-white text-xl font-bold overflow-hidden">
                    {avatarUrl && isAllowedPostImageUrl(avatarUrl) ? <img loading="lazy" src={optimizedAvatarUrl(avatarUrl, 128)} className="w-full h-full object-cover" alt="" /> : displayName?.[0] || me?.username?.[0]}
                  </div>
                </div>
                <div className="pb-1">
                  <div className="font-medium inline-flex items-center gap-1.5 flex-wrap">
                    {displayName || me?.username}
                    <UserBadge isPrivate={isPrivate} isVerified={me?.isVerified} isAdmin={me?.isAdmin} size={16} />
                    <ProfileBadgeShelf user={{ isAdmin: me?.isAdmin, createdAt: me?.createdAt, badges: equippedBadges }} size={18} />
                  </div>
                  <div className="text-sm text-muted">@{me?.username}</div>
                </div>
              </div>
            </div>
          </div>

          <div className="rounded-2xl border border-app p-3.5 space-y-4">
            <div>
              <div className="font-bold">アバターデコレーション</div>
              <div className="grid grid-cols-3 sm:grid-cols-6 gap-2 mt-2.5">
                <button
                  onClick={() => setAvatarDecoration(null)}
                  className={`aspect-square rounded-xl border-2 flex items-center justify-center text-[11px] text-muted transition-all press-scale ${!avatarDecoration ? "border-[var(--accent)]" : "border-app hover:border-muted"}`}
                >
                  なし
                </button>
                {AVATAR_DECORATION_IDS.map((id) => (
                  <button
                    key={id}
                    onClick={() => setAvatarDecoration(id)}
                    title={AVATAR_DECORATION_LABELS[id]}
                    className={`aspect-square rounded-xl border-2 flex flex-col items-center justify-center gap-1 p-1.5 transition-all press-scale ${avatarDecoration === id ? "border-[var(--accent)]" : "border-app hover:border-muted"}`}
                  >
                    <span className={`avatar-deco-swatch avatar-deco-${id} w-6 h-6`} />
                    <span className="text-[10px] text-muted truncate w-full text-center">{AVATAR_DECORATION_LABELS[id]}</span>
                  </button>
                ))}
              </div>
            </div>
            <div>
              <div className="font-bold">プロフィールバッジ</div>
              <div className="flex flex-wrap gap-2 mt-2.5">
                {EQUIPPABLE_BADGE_IDS.map((id) => {
                  const meta = BADGE_META[id];
                  const Icon = BADGE_ICONS[id];
                  const active = equippedBadges.includes(id);
                  return (
                    <button
                      key={id}
                      onClick={() => toggleBadge(id)}
                      className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-full border-2 text-xs font-medium transition-all press-scale ${active ? "border-[var(--accent)]" : "border-app hover:border-muted text-muted"}`}
                    >
                      <span className="inline-flex items-center justify-center w-5 h-5 rounded-full shrink-0" style={{ background: meta.bg, color: meta.fg }}>
                        <Icon size={12} strokeWidth={2.3} />
                      </span>
                      {meta.label}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          <div>
            <label className="text-sm text-muted">ユーザー名</label>
            <div className="grid gap-2 md:grid-cols-[1fr_auto] md:items-end">
              <div>
                <input className="input" value={username} onChange={(e) => setUsername(e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, "").slice(0, 20))} placeholder="username" />
                <div className="text-xs text-muted mt-1 inline-flex items-center gap-1"><AtSign size={12} /> 英小文字・数字・_ の3〜20文字（大文字は小文字に変換され、使えない文字は取り除かれます）</div>
                {me?.username && username !== me.username && (
                  <div className="text-xs mt-1" style={{ color: "#d97706" }} role="status">保存するとユーザー名が @{me.username} から @{username || "（空）"} に変わります</div>
                )}
              </div>
              <div className="text-xs text-muted">変更時は下の現在のパスワード入力を使用</div>
            </div>
          </div>
          <div>
            <label className="text-sm text-muted">表示名</label>
            <input className="input" value={displayName} onChange={(e) => setDisplayName(e.target.value)} maxLength={30} />
            <div className="text-xs text-muted mt-1">30字まで</div>
          </div>
          <div>
            <label className="text-sm text-muted">現在のパスワード (ユーザー名変更時に必要)</label>
            <div className="relative">
              <input type={showProfileCurrentPassword ? "text" : "password"} className="input pr-10" value={profileCurrentPassword} onChange={(e) => setProfileCurrentPassword(e.target.value)} placeholder="ユーザー名を変えない場合は空でOK" autoComplete="current-password" />
              <button
                type="button"
                onClick={() => setShowProfileCurrentPassword((v) => !v)}
                aria-label={showProfileCurrentPassword ? "パスワードを隠す" : "パスワードを表示"}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-muted hover:text-primary p-1"
              >
                {showProfileCurrentPassword ? <EyeOff size={18} /> : <Eye size={18} />}
              </button>
            </div>
          </div>
          <div>
            <label className="text-sm text-muted">カスタムステータス</label>
            <input className="input" value={customStatus} onChange={(e) => setCustomStatus(e.target.value)} maxLength={100} placeholder="今何してる? ひとことで表示" />
            <div className="text-xs text-muted mt-1">メンバー一覧やプロフィールカードにDiscord風で表示されます。</div>
          </div>
          <div>
            <label className="text-sm text-muted">自己紹介</label>
            <textarea className="input min-h-[100px]" value={bio} onChange={(e) => setBio(e.target.value)} maxLength={160} />
            <div className="text-xs text-muted mt-1">160字まで</div>
          </div>
          <div>
            <label className="text-sm text-muted">場所</label>
            <input className="input" value={profileLocation} onChange={(e) => setProfileLocation(e.target.value)} maxLength={50} placeholder="例: 東京" />
          </div>
          <div>
            <label className="text-sm text-muted">ウェブサイト</label>
            <input className="input" value={website} onChange={(e) => setWebsite(e.target.value)} maxLength={100} placeholder="https://example.com" />
          </div>
          <div>
            <label className="text-sm text-muted">誕生日</label>
            <input type="date" className="input" value={birthday} onChange={(e) => setBirthday(e.target.value)} />
            <div className="text-xs text-muted mt-1">プロフィールには月日のみ表示されます。</div>
          </div>
          <div>
            <label className="text-sm text-muted">アバター画像</label>
            <ProfileImagePicker preview={avatarUrl} fallbackText={displayName?.[0] || me?.username?.[0] || "?"} onFileSelect={handleAvatarFile} onRemove={() => { avatarUploadGenRef.current++; setUploadingAvatar(false); setAvatarUrl(""); }} removeLabel="アバターを削除" rounded="rounded-full" buttonLabel="アバターを選択" helperText="タップして画像を選択" />
          </div>
          <div>
            <label className="text-sm text-muted">プロフィールヘッダー画像</label>
            <ProfileImagePicker preview={bannerUrl} fallbackText="ヘッダー未設定" onFileSelect={handleBannerFile} onRemove={() => { bannerUploadGenRef.current++; setUploadingBanner(false); setBannerUrl(""); }} removeLabel="ヘッダーを削除" rounded="rounded-2xl" buttonLabel="ヘッダーを選択" helperText="白いファイル選択UIは表示しません" wide />
          </div>
          <div className="rounded-2xl border border-app p-4 space-y-3 bg-tertiary/20">
            <div>
              <div className="font-bold">SNSアカウント</div>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className="text-sm text-muted">X ユーザー名</label>
                <div className="relative mt-1 social-handle-field"><span className="social-handle-prefix" aria-hidden>@</span><input className="input social-handle-input" value={normalizeSocialHandle(xHandle)} onChange={(e) => setXHandle(normalizeSocialHandle(e.target.value))} placeholder="example" autoComplete="off" spellCheck={false} /></div>
              </div>
              <div>
                <label className="text-sm text-muted">Instagram ユーザー名</label>
                <div className="relative mt-1 social-handle-field"><span className="social-handle-prefix" aria-hidden>@</span><input className="input social-handle-input" value={normalizeSocialHandle(instagramHandle)} onChange={(e) => setInstagramHandle(normalizeSocialHandle(e.target.value))} placeholder="example" autoComplete="off" spellCheck={false} /></div>
              </div>
            </div>
          </div>
          <div className="flex items-center gap-3 flex-wrap">
            <button className="btn" onClick={saveProfile} disabled={savingProfile || uploadingAvatar || uploadingBanner || !me}>保存</button>
            {profileDirty && <span className="text-xs" style={{ color: "#d97706" }} role="status">未保存の変更があります</span>}
          </div>
          {meError && <div className="text-sm text-red-400">プロフィールの読み込みに失敗しました。ページを再読み込みしてください。</div>}
        </div>
      )}

      {tab === "appearance" && (
        <div className="card space-y-4">
          <div>
            <div className="font-bold mb-2">テーマ</div>
            <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
              {THEMES.map((t) => (
                <button key={t.id} onClick={() => changeTheme(t.id)} aria-pressed={theme === t.id} className={`p-3 rounded-lg border-2 text-left transition-all press-scale ${theme === t.id ? "border-[var(--accent)] ring-2 ring-[var(--accent)] animate-scale-in" : "border-transparent hover:border-app"}`} style={{ background: t.color }}>
                  <div className="w-full h-16 rounded mb-2" style={{ background: t.color, border: "1px solid rgba(255,255,255,0.1)" }} />
                  <div className={`text-sm font-medium ${t.id === "light" ? "text-black" : "text-white"}`}>{t.name}{theme === t.id ? " ✓ 選択中" : ""}</div>
                </button>
              ))}
            </div>
          </div>
          <div>
            <div className="font-bold mb-2">アクセントカラー</div>
            <div className="flex items-center gap-3 flex-wrap">
              <input type="color" value={accentColor} onChange={(e) => changeAccentColor(e.target.value)} className="w-12 h-12 rounded cursor-pointer" />
              <input className="input flex-1 min-w-[180px]" value={accentColor} onChange={(e) => changeAccentColor(e.target.value)} />
              <div className="flex gap-2">
                {["#5865F2", "#EB459E", "#57F287", "#FEE75C", "#ED4245", "#00B0FF"].map((c) => (
                  <button key={c} onClick={() => changeAccentColor(c)} aria-pressed={accentColor === c} aria-label={`アクセントカラー ${c}${accentColor === c ? "（選択中）" : ""}`} className={`w-8 h-8 rounded-full border-2 border-app ${accentColor === c ? "outline outline-2 outline-offset-2 outline-[var(--text-primary)]" : ""}`} style={{ background: c }} />
                ))}
              </div>
            </div>
          </div>
          <div>
            <div className="font-bold mb-2">BGM (ミュージック)</div>
            <Link href="/music" className="text-sm accent font-bold">音楽ページで聴く・プレイリストを作る →</Link>
            <NotifyToggle label="BGMを流す" checked={bgmEnabled} onChange={() => changeIllitBgmEnabled(!bgmEnabled)} />
            <div className="flex items-center gap-2 mt-2">
              <span className="text-sm text-muted shrink-0">音量</span>
              <input
                type="range"
                min={0}
                max={100}
                value={Math.round(bgmVolume * 100)}
                onChange={(e) => { const v = Number(e.target.value) / 100; setBgmVolume(v); setIllitBgmVolume(v); }}
                className="flex-1 h-6"
                aria-label="BGMの音量"
              />
              <span className="text-sm text-muted w-9 text-right tabular-nums">{Math.round(bgmVolume * 100)}%</span>
            </div>
            {bgmVolume === 0 && (
              <p className="text-sm text-amber-700 dark:text-amber-400 mt-1">音量が 0 になっています。BGMをオンにしても音が出ません。</p>
            )}
            {bgmEnabled && (
              <>
                <div className="flex flex-wrap gap-2 mt-2.5">
                  <button
                    onClick={() => { setBgmArtist("all"); setBgmVisibleCount(60); }}
                    aria-pressed={bgmArtist === "all"}
                    className={`px-3 py-2 rounded-full text-sm font-bold ${bgmArtist === "all" ? "bg-[var(--accent)] text-white" : "border border-app hover:bg-tertiary"}`}
                  >
                    {bgmArtist === "all" ? "✓ " : ""}すべて
                  </button>
                  {MUSIC_ARTISTS.map((a) => (
                    <button
                      key={a.id}
                      onClick={() => { setBgmArtist(a.id); setBgmVisibleCount(60); }}
                      aria-pressed={bgmArtist === a.id}
                      className={`px-3 py-2 rounded-full text-sm font-bold ${bgmArtist === a.id ? "text-white" : "border border-app hover:bg-tertiary"}`}
                      style={bgmArtist === a.id ? { background: a.gradient } : undefined}
                    >
                      {bgmArtist === a.id ? "✓ " : ""}{a.name}
                    </button>
                  ))}
                </div>
                <div className="grid grid-cols-2 gap-2 mt-2.5 max-h-96 overflow-y-auto pr-1">
                  {visibleBgmSongs.map((s) => (
                    <button
                      key={s.id}
                      onClick={() => changeIllitBgmSong(s.id)}
                      className={`p-3 rounded-lg border-2 text-left transition-all press-scale flex items-center gap-2.5 ${bgmSong === s.id ? "border-[var(--accent)] bg-[var(--accent)]/10 animate-scale-in" : "border-app hover:bg-tertiary"}`}
                    >
                      <span className="w-10 h-10 rounded-lg shrink-0 relative overflow-hidden flex items-center justify-center text-white font-bold text-sm" style={jacketStyle(s.id)}>
                        {s.cover && <CoverImage src={s.cover} alt={s.title} className="absolute inset-0 w-full h-full object-cover" />}
                        {s.title[0]}
                      </span>
                      <span className="min-w-0">
                        <span className="text-sm font-medium block truncate">{bgmSong === s.id ? "✓ " : ""}{s.title}</span>
                        <span className="text-sm text-muted mt-0.5 block">{s.key}・{s.bpm} BPM{s.audioFile ? "・原曲" : "・シンセ"}</span>
                      </span>
                    </button>
                  ))}
                </div>
                {bgmVisibleCount < bgmSongList.length && (
                  <button type="button" onClick={() => setBgmVisibleCount((c) => c + 60)} className="w-full py-2 text-sm text-muted hover:text-primary">
                    もっと見る（残り{bgmSongList.length - bgmVisibleCount}曲）
                  </button>
                )}
              </>
            )}
          </div>
        </div>
      )}

      {tab === "uimode" && (
        <div className="card space-y-3">
          <p className="text-sm text-muted mb-2">切替後は自動でリロードされます。</p>
          {UI_MODES.map((m) => {
            const Icon = m.icon;
            return (
              <button key={m.id} onClick={() => saveUiMode(m.id)} disabled={savingUiMode || uiMode === m.id} aria-pressed={uiMode === m.id} className={`w-full text-left p-4 rounded-lg border-2 flex items-start gap-3 transition-all press-scale ${uiMode === m.id ? "border-[var(--accent)] bg-[var(--accent)]/10 animate-scale-in cursor-default" : "border-app hover:bg-tertiary"}`}>
                <Icon size={24} className={uiMode === m.id ? "accent" : "text-muted"} />
                <div>
                  <div className="font-bold">{m.name}{uiMode === m.id ? " ✓ 選択中" : ""}</div>
                  <div className="text-sm text-muted">{m.desc}</div>
                </div>
              </button>
            );
          })}
        </div>
      )}

      {tab === "password" && (
        <div className="card space-y-3">
          <div>
            <label className="text-sm text-muted">現在のパスワード</label>
            <div className="relative">
              <input type={showCurrentPassword ? "text" : "password"} className="input pr-10" value={passwordCurrentPassword} onChange={(e) => setPasswordCurrentPassword(e.target.value)} autoComplete="current-password" />
              <button
                type="button"
                onClick={() => setShowCurrentPassword((v) => !v)}
                aria-label={showCurrentPassword ? "パスワードを隠す" : "パスワードを表示"}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-muted hover:text-primary p-1"
              >
                {showCurrentPassword ? <EyeOff size={18} /> : <Eye size={18} />}
              </button>
            </div>
          </div>
          <div>
            <label className="text-sm text-muted">新しいパスワード</label>
            <div className="relative">
              <input type={showNewPassword ? "text" : "password"} className="input pr-10" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} autoComplete="new-password" maxLength={128} />
              <button
                type="button"
                onClick={() => setShowNewPassword((v) => !v)}
                aria-label={showNewPassword ? "パスワードを隠す" : "パスワードを表示"}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-muted hover:text-primary p-1"
              >
                {showNewPassword ? <EyeOff size={18} /> : <Eye size={18} />}
              </button>
            </div>
          </div>
          <div>
            <label className="text-sm text-muted">新しいパスワード (確認)</label>
            <div className="relative">
              <input type={showNewPassword2 ? "text" : "password"} className="input pr-10" value={newPassword2} onChange={(e) => setNewPassword2(e.target.value)} autoComplete="new-password" maxLength={128} />
              <button
                type="button"
                onClick={() => setShowNewPassword2((v) => !v)}
                aria-label={showNewPassword2 ? "パスワードを隠す" : "パスワードを表示"}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-muted hover:text-primary p-1"
              >
                {showNewPassword2 ? <EyeOff size={18} /> : <Eye size={18} />}
              </button>
            </div>
          </div>
          {/* 2026-12-17 日次 #20: 要件と副作用を事前に表示する。 */}
          <div className="text-xs text-muted space-y-1">
            <div>新しいパスワードは8〜128文字・72バイト以内です（日本語などは1文字で複数バイトになります）。現在のパスワードと同じものは使えません。</div>
            <div>変更すると、他の端末はログアウトされ、発行済みの復旧コードは失効します。必要なら変更後に復旧コードを再発行してください。</div>
            {newPassword && (
              <div role="status">
                現在 {newPassword.length}文字 / {new TextEncoder().encode(newPassword).length}バイト
                {newPassword.length < 8 ? "（8文字以上必要です）" : new TextEncoder().encode(newPassword).length > 72 ? "（72バイトを超えています）" : ""}
              </div>
            )}
          </div>
          <button className="btn" onClick={changePassword} disabled={changingPassword}>パスワードを変更</button>
        </div>
      )}

      {tab === "notifications" && (
        <div className="space-y-4">
          {/* 2026-12-12 日次 #1・#4 (通知班): OS通知の許可状態と
              Web Push (ブラウザを閉じていても届く通知) の設定。
              通知タブの先頭 (「通知バナー」カードの上) に置く。 */}
          <NotificationPermissionSettings />
          <div className="card space-y-1">
            <div className="font-bold">通知バナー</div>
            <NotifyToggle label="通知バナーを表示する" checked={notifyBanner} onChange={() => toggleNotifyBanner()} />
          </div>
          <div className="card space-y-1">
            <div className="font-bold">サウンド</div>
            <NotifyToggle
              label="効果音を鳴らす"
              checked={uiSoundPrefs.enabled}
              onChange={() => setUiSoundPrefsState(setUiSoundPrefs({ enabled: !uiSoundPrefs.enabled }))}
            />
            <div className="flex items-center gap-2 mt-2">
              <span className="text-sm text-muted shrink-0">音量</span>
              <input
                type="range"
                min={0}
                max={100}
                value={Math.round(uiSoundPrefs.volume * 100)}
                onChange={(e) => { const v = Number(e.target.value) / 100; setUiSoundPrefsState(setUiSoundPrefs({ volume: v })); }}
                className="flex-1 h-6"
                aria-label="効果音の音量"
              />
              <span className="text-sm text-muted w-9 text-right tabular-nums">{Math.round(uiSoundPrefs.volume * 100)}%</span>
              <button type="button" onClick={() => playUiSound("notify")} className="btn-ghost px-3 py-1.5 text-sm shrink-0">試聴</button>
            </div>
          </div>
          <div className="card space-y-1">
            <NotifyToggle label="いいね・リアクション" checked={notifyPrefs.notifyLikes} onChange={() => toggleNotifyPref("notifyLikes")} />
            <NotifyToggle label="リツイート" checked={notifyPrefs.notifyReposts} onChange={() => toggleNotifyPref("notifyReposts")} />
            <NotifyToggle label="返信・コメント" checked={notifyPrefs.notifyReplies} onChange={() => toggleNotifyPref("notifyReplies")} />
            <NotifyToggle label="@メンション" checked={notifyPrefs.notifyMentions} onChange={() => toggleNotifyPref("notifyMentions")} />
            <NotifyToggle label="フォロー" checked={notifyPrefs.notifyFollows} onChange={() => toggleNotifyPref("notifyFollows")} />
            <NotifyToggle label="フォロー申請" checked={notifyPrefs.notifyFollowRequests} onChange={() => toggleNotifyPref("notifyFollowRequests")} />
            <NotifyToggle label="引用" checked={notifyPrefs.notifyQuotes} onChange={() => toggleNotifyPref("notifyQuotes")} />
            <NotifyToggle label="投稿通知（購読中）" checked={notifyPrefs.notifyPosts} onChange={() => toggleNotifyPref("notifyPosts")} />
            <NotifyToggle label="グループの招待・管理人・通話開始" checked={notifyPrefs.notifyGroups} onChange={() => toggleNotifyPref("notifyGroups")} />
            <NotifyToggle label="伝言ゲームの開催" checked={notifyPrefs.notifyGameHosted} onChange={() => toggleNotifyPref("notifyGameHosted")} />
            <NotifyToggle label="全体通知・通報の対応結果" checked={notifyPrefs.notifyAnnouncement} onChange={() => toggleNotifyPref("notifyAnnouncement")} />
          </div>
          <div className="card space-y-1">
            <div className="font-bold">センシティブな投稿</div>
            {([
              { value: "show", label: "表示する", desc: "そのまま表示します" },
              { value: "blur", label: "タップして表示", desc: "ぼかして表示し、タップで解除します" },
              { value: "hide", label: "表示しない", desc: "一覧に表示しません" },
            ] as const).map((opt) => (
              <button key={opt.value} type="button" onClick={() => changeSensitiveVisibility(opt.value)} className="w-full flex items-center gap-3 py-2 border-b border-app last:border-b-0 text-left">
                <span className={`w-5 h-5 rounded-full border-2 flex items-center justify-center shrink-0 ${sensitiveVisibility === opt.value ? "border-[var(--accent)]" : "border-app"}`}>
                  {sensitiveVisibility === opt.value && <span className="w-3 h-3 rounded-full accent-bg" />}
                </span>
                <span>
                  <span className="block text-sm font-medium">{opt.label}</span>
                  <span className="block text-xs text-muted">{opt.desc}</span>
                </span>
              </button>
            ))}
          </div>
          <PostNotifySubscriptionsCard />
        </div>
      )}

      {tab === "ai" && (
        <div className="card space-y-4">
          <div>
            <div className="font-bold">AIに渡す補足データ</div>
          </div>
          <textarea
            className="input min-h-[220px]"
            value={aiPersonaNotes}
            onChange={(e) => setAiPersonaNotes(e.target.value.slice(0, 12000))}
            placeholder="例：趣味・仕事・経歴"
          />
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <label className="btn-ghost border border-app inline-flex items-center gap-2 cursor-pointer">
              <Upload size={14} /> テキストファイルを追加
              <input
                type="file"
                accept=".txt,.md,.markdown,.json,.csv,.log,.yaml,.yml,.xml"
                className="hidden"
                onChange={async (e) => {
                  const file = e.target.files?.[0];
                  if (file) await handleAiMemoFile(file);
                  e.currentTarget.value = "";
                }}
              />
            </label>
            <div className="text-xs text-muted">{aiPersonaNotes.length}/12000文字</div>
          </div>
          <div className="flex items-center gap-3 flex-wrap">
            <button className="btn" onClick={saveAiProfile} disabled={savingAi || !me}>{savingAi ? "保存中..." : "AIデータを保存"}</button>
            {aiDirty && <span className="text-xs" style={{ color: "#d97706" }} role="status">未保存の変更があります</span>}
          </div>
        </div>
      )}

      {tab === "support" && (
        <div className="card space-y-4">
          <div>
            <div className="font-bold">バグ報告・要望・お問い合わせ</div>
          </div>
          <SupportForm />
        </div>
      )}

      {/* 2026-12-16 日次 #23: 通話前にマイク・スピーカー・カメラを
          確認・変更できる場所。選択は保存され次回通話から有効。 */}
      {tab === "voice" && (
        <div className="card space-y-4">
          <h2 className="font-bold">音声・ビデオ</h2>
          <CallDeviceSettings micTest placement="bottom" />
        </div>
      )}

      {tab === "devices" && <DevicesTab />}

      {tab === "trash" && <PostTrashTab />}

      {tab === "privacy" && (
        <div className="card space-y-4">
          <div className="flex items-start justify-between gap-4 p-3 rounded-2xl bg-tertiary/40">
            <div>
              <div className="font-medium inline-flex items-center gap-2"><Lock size={16} /> 鍵アカウント</div>
              <div className="text-sm text-muted mt-1">解除すると、保留中のフォロー申請はすべて承認されます。</div>
            </div>
            <button type="button" role="switch" aria-checked={isPrivate} disabled={privacySaving} onClick={() => togglePrivate()} className={`w-11 h-6 rounded-full relative transition-colors shrink-0 ${isPrivate ? "accent-bg" : "bg-tertiary"}`}>
              <span className={`absolute top-0.5 left-0.5 w-5 h-5 bg-white rounded-full transition-transform ${isPrivate ? "translate-x-5" : ""}`} />
            </button>
          </div>
          <div className="flex items-start justify-between gap-4 p-3 rounded-2xl bg-tertiary/40">
            <div>
              <div className="font-medium inline-flex items-center gap-2"><EyeOff size={16} /> オンライン表示を隠す</div>
            </div>
            <button type="button" role="switch" aria-checked={hideOnlineStatus} disabled={privacySaving} onClick={() => patchPrivacy({ hideOnlineStatus: !hideOnlineStatus }, !hideOnlineStatus ? "オンライン表示を非表示にしました" : "オンライン表示を公開しました")} className={`w-11 h-6 rounded-full relative transition-colors shrink-0 ${hideOnlineStatus ? "accent-bg" : "bg-tertiary"}`}>
              <span className={`absolute top-0.5 left-0.5 w-5 h-5 bg-white rounded-full transition-transform ${hideOnlineStatus ? "translate-x-5" : ""}`} />
            </button>
          </div>
          <div className="flex items-start justify-between gap-4 p-3 rounded-2xl bg-tertiary/40">
            <div>
              <div className="font-medium inline-flex items-center gap-2"><Activity size={16} /> アクティビティを公開しない</div>
              <div className="text-sm text-muted mt-1">アクティビティを他のユーザーに表示しない</div>
            </div>
            <button type="button" role="switch" aria-checked={hideActivity} disabled={privacySaving} onClick={() => patchPrivacy({ hideActivity: !hideActivity }, !hideActivity ? "アクティビティを非公開にしました" : "アクティビティを公開しました")} className={`w-11 h-6 rounded-full relative transition-colors shrink-0 ${hideActivity ? "accent-bg" : "bg-tertiary"}`}>
              <span className={`absolute top-0.5 left-0.5 w-5 h-5 bg-white rounded-full transition-transform ${hideActivity ? "translate-x-5" : ""}`} />
            </button>
          </div>
          <div>
            <Link href="/settings/blocked" className="btn-ghost border border-app inline-block mt-3">ブロック/ミュート一覧を見る</Link>
            <Link href="/settings/muted" className="btn-ghost border border-app inline-block mt-3 ml-2">ミュート一覧を見る</Link>
          </div>
          <div>
            <div className="font-bold flex items-center gap-1.5">
              <span style={{ color: "#4CC38A" }}>★</span> 親しい友達
            </div>
            <p className="text-sm text-muted mt-1">追加や解除は相手に通知されません。</p>
            <Link href="/settings/close-friends" className="btn-ghost border border-app inline-block mt-3">親しい友達を管理</Link>
          </div>
          <MutedWordsManager />
          <VerificationRequestCard />
          <FollowRequestsSection />
        </div>
      )}

      {tab === "accounts" && (
        <div className="space-y-4">
          <div className="card space-y-4">
            <div>
              <div className="font-bold">別アカウントに切り替え</div>
            </div>
            <div className="grid gap-3 md:grid-cols-2">
              <div>
                <label className="text-sm text-muted">切り替え先ユーザー名</label>
                <input className="input" value={switchUsername} onChange={(e) => setSwitchUsername(e.target.value)} placeholder="username" />
              </div>
              <div>
                <label className="text-sm text-muted">パスワード</label>
                <div className="relative">
                  <input type={showSwitchPassword ? "text" : "password"} className="input pr-10" value={switchPassword} onChange={(e) => setSwitchPassword(e.target.value)} placeholder="パスワード" autoComplete="current-password" />
                  <button
                    type="button"
                    onClick={() => setShowSwitchPassword((v) => !v)}
                    aria-label={showSwitchPassword ? "パスワードを隠す" : "パスワードを表示"}
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-muted hover:text-primary p-1"
                  >
                    {showSwitchPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                  </button>
                </div>
              </div>
            </div>
            <button className="btn" onClick={switchAccount} disabled={switchLoading}>{switchLoading ? "切り替え中..." : "このアカウントに切り替え"}</button>
          </div>

          <div className="card space-y-3">
            <div>
              <div className="font-bold">この端末に追加済みのアカウント</div>
            </div>
            {savedAccounts.length === 0 && <div className="text-sm text-muted">まだ保存されたアカウントはありません</div>}
            <div className="space-y-2">
              {savedAccounts.map((account) => {
                const isSwitching = quickSwitchUsername === account.username;
                const tokenStatus = getSwitchTokenStatus(account);
                const isCurrent = account.username === me?.username;
                return (
                  <div key={account.username} className="flex items-center gap-3 rounded-2xl bg-tertiary/40 p-3">
                    <button
                      type="button"
                      onClick={() => (tokenStatus === "valid" ? quickSwitchAccount(account.username) : setSwitchUsername(account.username))}
                      disabled={isCurrent || isSwitching || quickSwitchUsername !== ""}
                      aria-current={isCurrent ? "true" : undefined}
                      className={`flex items-center gap-3 min-w-0 flex-1 text-left ${isCurrent ? "cursor-default" : ""}`}
                    >
                      <div className="w-11 h-11 rounded-full accent-bg overflow-hidden flex items-center justify-center text-white font-bold shrink-0">
                        {/* B1以前の任意ホストアバターは描画せずイニシャルに落とす。 */}
                        {account.avatarUrl && isAllowedPostImageUrl(account.avatarUrl) ? <img loading="lazy" src={optimizedAvatarUrl(account.avatarUrl, 96)} alt="" className="w-full h-full object-cover" /> : account.displayName?.[0] || account.username[0]?.toUpperCase()}
                      </div>
                      <div className="min-w-0">
                        <div className="font-medium truncate">{account.displayName || account.username}</div>
                        <div className="text-xs text-muted truncate">
                          @{account.username}
                          {isCurrent ? (
                            <span className="ml-1.5 accent">・現在のアカウント</span>
                          ) : tokenStatus === "valid" ? (
                            <span className="ml-1.5 accent">・{isSwitching ? "切り替え中…" : "タップで切り替え"}</span>
                          ) : tokenStatus === "expired" ? (
                            <span className="ml-1.5">・期限切れ：パスワードが必要</span>
                          ) : (
                            <span className="ml-1.5">・未発行：パスワードが必要</span>
                          )}
                        </div>
                      </div>
                    </button>
                    {isCurrent && tokenStatus !== "valid" && (
                      <button
                        type="button"
                        onClick={() => reissueToken(account.username)}
                        disabled={reissuingUsername === account.username || quickSwitchUsername !== "" || (reissueCooldownUsername === account.username && reissueCooldownUntil > cooldownNow)}
                        className="text-xs accent hover:underline shrink-0"
                      >
                        {reissuingUsername === account.username ? "再発行中…" : reissueCooldownUsername === account.username && reissueCooldownUntil > cooldownNow ? `再発行まであと${Math.max(1, Math.ceil((reissueCooldownUntil - cooldownNow) / 1000))}秒` : "トークンを再発行"}
                      </button>
                    )}
                    <button type="button" onClick={() => forgetSavedAccount(account.username)} disabled={quickSwitchUsername !== ""} className="text-xs text-muted hover:text-red-400 shrink-0 disabled:opacity-50">端末から削除</button>
                  </div>
                );
              })}
            </div>
          </div>
          {/* 2026-11-30 連続スイープ 2341 #9: コード state は SettingsPage 側で
              持つため、タブを切り替えてもカードが消えずコードが残る。 */}
          <RecoveryCodeCard code={recoveryCode} expiresAt={recoveryCodeExpiresAt} onIssued={(c, e) => { setRecoveryCode(c); setRecoveryCodeExpiresAt(e); }} />
          <DeleteAccountCard username={me?.username} meLoaded={!!me} />
        </div>
          )}
        </div>
      </section>
    </div>
  );
}

function normalizeSocialHandle(value?: string | null) {
  return String(value || "")
    .trim()
    .replace(/^@+/, "")
    .replace(/^https?:\/\/(?:www\.)?(?:x\.com|twitter\.com|instagram\.com)\//i, "")
    .replace(/^@+/, "")
    .replace(/\s/g, "")
    .replace(/[?#].*$/, "")
    .replace(/\/$/, "")
    .slice(0, 50);
}

// 設定の検索用。項目名と、中にある設定を思い出すための言葉。
const TAB_KEYWORDS: Record<string, string> = {
  profile: "プロフィール 名前 表示名 自己紹介 アイコン アバター ヘッダー バナー",
  appearance: "外観 テーマ 色 ダーク ライト アクセント カラー",
  uimode: "uiモード レイアウト 画面",
  password: "パスワード ログイン セキュリティ",
  trash: "ゴミ箱 削除 復元",
  notifications: "通知 プッシュ 音",
  privacy: "プライバシー ブロック ミュート 非公開 鍵 親しい友達",
  voice: "音声 ビデオ マイク スピーカー カメラ 通話 デバイス テスト",
  devices: "端末 デバイス ログイン中 セッション ログアウト",
  accounts: "アカウント管理 切り替え ログアウト",
  ai: "aiデータ 学習",
  support: "サポート ヘルプ 問い合わせ",
};

function TabBtn({ active, children, onClick, hidden }: any) {
  if (hidden) return null;
  return (
    <button onClick={onClick} className={`settings-tab px-3 py-2.5 text-sm border-b-2 transition-colors whitespace-nowrap ${active ? "is-active border-[var(--accent)] text-primary" : "border-transparent text-muted hover:text-primary"}`}>
      {children}
    </button>
  );
}

function NotifyToggle({ label, checked, onChange }: { label: string; checked: boolean; onChange: () => void }) {
  return (
    <div className="flex items-center justify-between py-2 border-b border-app last:border-b-0">
      <span className="text-sm">{label}</span>
      <span className="flex items-center gap-2 shrink-0">
        <span className={`text-sm font-bold ${checked ? "accent" : "text-muted"}`}>{checked ? "オン" : "オフ"}</span>
        <button type="button" role="switch" aria-checked={checked} onClick={onChange} className={`w-11 h-6 rounded-full relative transition-colors shrink-0 ${checked ? "accent-bg" : "bg-tertiary"}`}>
          <span className={`absolute top-0.5 left-0.5 w-5 h-5 bg-white rounded-full transition-transform ${checked ? "translate-x-5" : ""}`} />
        </button>
      </span>
    </div>
  );
}

function ProfileImagePicker({
  preview,
  fallbackText,
  onFileSelect,
  onRemove,
  removeLabel,
  rounded,
  buttonLabel,
  helperText,
  wide = false,
}: {
  preview: string;
  fallbackText: string;
  onFileSelect: (file: File) => void | Promise<void>;
  onRemove?: () => void;
  removeLabel?: string;
  rounded: string;
  buttonLabel: string;
  helperText?: string;
  wide?: boolean;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  // 2026-11-26 日次 #14: B1以前に保存された任意ホストの画像をプレビューで
  // 生描画していたため、allowlist 対象外の preview は描画しない（ヘッダー
  // プレビュー :601,607 と同じガード）。許可外のときはフォールバック表示になる。
  const showPreview = !!preview && isAllowedPostImageUrl(preview);

  return (
    <div className="space-y-3">
      <input
        ref={inputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) onFileSelect(file);
          e.currentTarget.value = "";
        }}
      />
      <button
        type="button"
        onClick={() => inputRef.current?.click()}
        className={`group relative overflow-hidden border border-app bg-tertiary/40 active:scale-[0.99] transition ${wide ? `w-full ${rounded}` : `inline-flex ${rounded}`}`}
      >
        {wide ? (
          <div className={`h-36 w-full ${showPreview ? "bg-tertiary" : "bg-tertiary"} ${rounded}`} style={showPreview ? { backgroundImage: cssBackgroundUrl(preview), backgroundSize: "cover", backgroundPosition: "center" } : undefined}>
            {!showPreview && <div className="w-full h-full flex items-center justify-center text-sm text-muted">{fallbackText}</div>}
          </div>
        ) : (
          <div className={`w-20 h-20 accent-bg flex items-center justify-center text-white text-2xl font-bold overflow-hidden ${rounded}`}>
            {showPreview ? <img src={preview} className="w-full h-full object-cover" alt="" /> : fallbackText}
          </div>
        )}
        <div className="absolute inset-x-0 bottom-0 bg-black/45 text-white text-xs px-3 py-2 flex items-center justify-center gap-2">
          <Upload size={14} /> {buttonLabel}
        </div>
      </button>
      {/* 2026-12-10 日次 #9: 画像の削除ボタンを付ける。従来は選択ボタン
          しかなく、一度設定した画像を外せなかった。押すと空文字になり、
          「保存」で空文字が送られてサーバーが null にする
          （/api/me は "" を null 化する。ファイル選択と同じく保存まで
          確定しない）。画像が無いときは出さない。 */}
      {onRemove && preview && (
        <button type="button" onClick={onRemove} className="text-sm text-red-400 hover:underline self-start">
          {removeLabel || "画像を削除"}
        </button>
      )}
      {helperText && <div className="text-xs text-muted">{helperText}</div>}
    </div>
  );
}

function RecoveryCodeCard({ code, expiresAt, onIssued }: { code: string | null; expiresAt: string | null; onIssued: (code: string, expiresAt: string | null) => void }) {
  // C4: アカウント復旧コードの発行。ログイン中に発行しておく使い捨てコード
  // (7 日有効・1 回限り)。平文はこの画面でのみ一度だけ表示する。
  // 2026-11-30 連続スイープ 2341 #9: code / expiresAt は親 (SettingsPage)
  // の state で持つ。従来はこのカード内の useState だったため、タブ切替で
  // アンマウントされて発行直後のコードが消えた。
  const [issuing, setIssuing] = useState(false);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  // 2026-12-12 連続スイープ 2341 #5: 発行時に現在パスワードの再認証が
  // 必須になったため、入力欄を持ち currentPassword を送る。
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);

  const issue = async () => {
    if (!confirm("新しい復旧コードを発行しますか?以前のコードは使えなくなります。")) return;
    setIssuing(true);
    setError("");
    try {
      const res = await fetch("/api/account-recovery/token", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ currentPassword: password }),
      });
      const d = await res.json();
      if (!res.ok) throw new Error(d.error || "発行に失敗しました");
      onIssued(d.recoveryCode, d.expiresAt);
      setCopied(false);
      setPassword("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "発行に失敗しました");
    } finally {
      setIssuing(false);
    }
  };

  const copy = async () => {
    if (!code) return;
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      alert(code);
    }
  };

  return (
    <div className="card space-y-3">
      <div>
        <div className="font-bold inline-flex items-center gap-2"><LockKeyhole size={16} /> アカウント復旧コード</div>
        <div className="text-sm text-muted mt-1">アカウントを削除した後に復旧するには、ログイン中に発行した使い捨てコードが必要です。コードは 7 日間有効で、1 回だけ使えます。この画面を閉じると二度と表示されないので、安全な場所に保管してください。</div>
      </div>
      {code && (
        <div className="rounded-2xl bg-tertiary/40 p-3 space-y-2">
          <div className="font-mono text-sm break-all select-all">{code}</div>
          {expiresAt && <div className="text-xs text-muted">有効期限: {new Date(expiresAt).toLocaleString("ja-JP")}</div>}
          <button className="btn-ghost border border-app text-sm" onClick={copy}>{copied ? "コピー済み" : "コードをコピー"}</button>
        </div>
      )}
      {error && <div className="text-sm text-red-400">{error}</div>}
      <div className="relative">
        <input type={showPassword ? "text" : "password"} className="input pr-10" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="現在のパスワード" autoComplete="current-password" />
        <button
          type="button"
          onClick={() => setShowPassword((v) => !v)}
          aria-label={showPassword ? "パスワードを隠す" : "パスワードを表示"}
          className="absolute right-2 top-1/2 -translate-y-1/2 text-muted hover:text-primary p-1"
        >
          {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
        </button>
      </div>
      <button className="btn" onClick={issue} disabled={issuing || !password}>{issuing ? "発行中..." : "復旧コードを発行"}</button>
    </div>
  );
}

function DeleteAccountCard({ username, meLoaded }: { username?: string | null; meLoaded?: boolean }) {
  // アカウント削除。削除 API (DELETE /api/me) はパスワード確認付きで、
  // 投稿・DM・フォロー・通知・セッション等をすべて連鎖削除する。
  // 削除後は復旧ページへ移動する (signOut はしない。/recover が古い JWT
  // Cookie を鍵に復旧するため、Cookie を消すと復旧できなくなる)。
  const router = useRouter();
  const [password, setPassword] = useState("");
  // 2026-12-07 連続スイープ 1541 #12: 削除カードのパスワード欄にも
  // 表示切替を付ける (autoComplete="current-password" は既存)。
  const [showDeletePassword, setShowDeletePassword] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState(false);
  // 2026-11-29 連続スイープ 1541 #22: リダイレクトタイマーを保持し、
  // アンマウント時にクリアする（離脱後の意図しない遷移を防ぐ）。
  const redirectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const deletedRef = useRef(false);
  useEffect(() => {
    return () => {
      if (redirectTimerRef.current) clearTimeout(redirectTimerRef.current);
      // 2026-12-12 連続スイープ 2341 #24: 削除直後のタブ切替でこの
      // カードがアンマウントされても復旧ページへ遷移する。従来は
      // タイマーだけ消えて遷移しなかった。
      if (deletedRef.current) router.replace("/recover");
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const remove = async () => {
    // 2026-11-30 連続スイープ 2341 #32: me 未読込の間は削除しない。従来は
    // username が undefined でも削除が進み、削除済みアカウントの保存行が
    // 端末に残った（ボタンも meLoaded で無効化する）。
    if (!meLoaded) {
      setError("アカウント情報を読み込めていません。少し待ってからもう一度お試しください");
      return;
    }
    if (!password) {
      setError("現在のパスワードを入力してください");
      return;
    }
    if (!confirm("本当にアカウントを削除しますか？投稿・DM・フォロー・サーバー参加など、すべてのデータが削除され、元に戻せません。")) return;
    if (!confirm("最終確認です。削除すると投稿やDMはすべて消えます。復旧コードを発行済みの場合のみ、7日以内に復旧ページからアカウントを再作成できます（投稿等は戻りません）。削除しますか？")) return;
    setDeleting(true);
    setError("");
    try {
      const res = await fetch("/api/me", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ currentPassword: password }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.error || "削除に失敗しました");
      // 端末に保存した切替用アカウント情報も消す (サーバー側の切替トークンは
      // 削除 API が無効化済みのため、revoke は失敗しても遷移を続ける)。
      // 2026-11-29 連続スイープ 1541 #22: revoke を await する。従来は
      // await なしで、遷移で revoke fetch が切られうる構造だった。
      if (username) await removeSavedAccount(username);
      setDone(true);
      deletedRef.current = true;
      redirectTimerRef.current = setTimeout(() => router.replace("/recover"), 1200);
    } catch (e) {
      setError(e instanceof Error ? e.message : "削除に失敗しました");
    } finally {
      setDeleting(false);
    }
  };

  if (done) {
    return (
      <div className="card space-y-3">
        <div className="font-bold text-red-400">アカウントを削除しました</div>
        <div className="text-sm text-muted">復旧ページへ移動しています。復旧コードを発行済みの場合は、7日以内にそこからアカウントを再作成できます。</div>
      </div>
    );
  }

  return (
    <div className="card space-y-3 border-red-500/30">
      <div>
        <div className="font-bold inline-flex items-center gap-2 text-red-400"><Trash2 size={16} /> アカウントを削除</div>
        <div className="text-sm text-muted mt-1">投稿・DM・フォロー・サーバー参加など、すべてのデータが削除され、元に戻せません。他のメンバーがいるサーバーのオーナーの場合は、先にサーバーを譲渡または削除してください。復旧コードを発行済みの場合は、削除後7日以内に復旧ページからアカウントを再作成できます（投稿等は戻りません）。</div>
      </div>
      <div>
        <label className="text-sm text-muted">現在のパスワード（確認用）</label>
        <div className="relative">
          <input type={showDeletePassword ? "text" : "password"} className="input pr-10" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="パスワード" autoComplete="current-password" />
          <button
            type="button"
            onClick={() => setShowDeletePassword((v) => !v)}
            aria-label={showDeletePassword ? "パスワードを隠す" : "パスワードを表示"}
            className="absolute right-2 top-1/2 -translate-y-1/2 text-muted hover:text-primary p-1"
          >
            {showDeletePassword ? <EyeOff size={18} /> : <Eye size={18} />}
          </button>
        </div>
      </div>
      {error && <div className="text-sm text-red-400">{error}</div>}
      <button className="btn-ghost border border-red-500/50 text-red-400" onClick={remove} disabled={deleting || !meLoaded}>{deleting ? "削除中..." : "アカウントを削除する"}</button>
    </div>
  );
}

function FollowRequestsSection() {
  // B5: 鍵アカウントへのフォロー申請一覧。承認すると初めて Follow が作られる。
  // 2341 #1: SWR キーに閲覧者 ID を含める。
  const { data: session } = useSession();
  const viewerId = (session?.user as any)?.id as string | undefined;
  const { data: requests, error: requestsError, mutate, isLoading } = useSWR(
    viewerId ? ["/api/follow-requests", viewerId] : null,
    strictFetcher,
    { shouldRetryOnError: false, dedupingInterval: 0 }
  );
  // 2026-12-09 連続スイープ 1541 #5: API は {items, hasMore,
  // nextCursor, nextCursorId, total} を返す。旧形式 (配列) も読める。
  const requestItems: any[] = Array.isArray(requests) ? requests : (requests?.items ?? []);
  const [extraRequests, setExtraRequests] = useState<any[]>([]);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [moreError, setMoreError] = useState<string | null>(null);
  // 2026-12-12 連続スイープ 2341 #16: 世代トークン。承認／拒否で一覧を
  // 読み直す前に飛行していた「もっと見る」の応答が、処理済み行を
  // 復活させないようにする。
  const loadGenRef = useRef(0);
  useEffect(() => {
    if (requests) setHasMore(Array.isArray(requests) ? false : !!requests.hasMore);
  }, [requests]);
  const loadMore = async () => {
    if (loadingMore || !hasMore) return;
    const gen = loadGenRef.current;
    const all = [...requestItems, ...extraRequests];
    const last = all[all.length - 1];
    if (!last?.createdAt) return;
    setLoadingMore(true);
    setMoreError(null);
    try {
      const res = await fetch(`/api/follow-requests?cursor=${encodeURIComponent(last.createdAt)}&cursorId=${encodeURIComponent(last.id)}`);
      if (!res.ok) throw new Error(`読み込みに失敗しました (${res.status})`);
      const data = await res.json();
      if (gen !== loadGenRef.current) return;
      const list = Array.isArray(data) ? data : (data?.items ?? []);
      setExtraRequests((prev) => {
        const existing = new Set([...requestItems, ...prev].map((r: any) => r.id));
        return [...prev, ...list.filter((r: any) => !existing.has(r.id))];
      });
      setHasMore(Array.isArray(data) ? false : !!data.hasMore);
    } catch {
      if (gen === loadGenRef.current) setMoreError("追加の読み込みに失敗しました");
    } finally {
      if (gen === loadGenRef.current) setLoadingMore(false);
    }
  };
  // 2026-12-12 連続スイープ 2341 #24: 単一 busyId の共有をやめ行単位の
  // 集合にする。他行の完了が実行中行のガードを外さない。
  const [busyIds, setBusyIds] = useState<Set<string>>(new Set());

  const decide = async (id: string, action: "approve" | "reject") => {
    // 2026-11-23 設定班 0741 #15 / 2341 #2 (同一原因のため1件として修正):
    // try/finally 化し、通信失敗でも busy が戻るようにする。従来は
    // fetch が reject すると該当行の承認/拒否ボタンが再読込まで押せなかった。
    if (busyIds.has(id)) return;
    setBusyIds((prev) => new Set(prev).add(id));
    try {
      const res = await fetch(`/api/follow-requests/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      if (res.ok) {
        // 承認・拒否で一覧が変わるため、追加ページをクリアして先頭から読み直す。
        // 2341 #16: 世代を進め、飛行中の「もっと見る」応答を破棄する。
        loadGenRef.current++;
        setExtraRequests([]);
        setHasMore(false);
        setLoadingMore(false);
        // 2026-12-13 連続スイープ 2341 #13: 再取得完了まで busy を保持する。
        await mutate().catch(() => {});
      }
      else alert((await res.json().catch(() => ({}))).error || "処理に失敗しました");
    } catch {
      alert("通信に失敗しました。もう一度お試しください");
    } finally {
      setBusyIds((prev) => { const next = new Set(prev); next.delete(id); return next; });
    }
  };

  return (
    <div className="card space-y-3">
      <div>
        <div className="font-bold inline-flex items-center gap-2"><UserPlus size={16} /> フォロー申請</div>
        <div className="text-sm text-muted mt-1">鍵アカウントへのフォロー申請です。承認するまで相手はフォロワーにならず、投稿も見られません。</div>
      </div>
      {requestsError && <div className="text-sm text-red-400">フォロー申請の読み込みに失敗しました<button className="underline ml-2" onClick={() => mutate()}>再読み込み</button></div>}
      {/* 2026-11-30 連続スイープ 2341 #7: 読込中は空メッセージを出さない。
          従来は data が undefined の間も「承認待ちの申請はありません」と出た。 */}
      {isLoading && <div className="text-sm text-muted">読み込み中…</div>}
      {!requestsError && !isLoading && requestItems.length === 0 && extraRequests.length === 0 && <div className="text-sm text-muted">承認待ちの申請はありません</div>}
      <div className="space-y-2">
        {/* 2026-11-29 連続スイープ 1541 #18: 非配列の成功ペイロードで描画が落ちないようガードする。 */}
        {/* 2026-12-12 連続スイープ 2341 #16: 境界ずれで先頭ページと
            追加ページが重なっても描画時に id で dedup する。 */}
        {(() => { const seen = new Set<string>(); return [...requestItems, ...extraRequests].filter((r: any) => !seen.has(r.id) && (seen.add(r.id), true)); })().map((r: any) => (
          <div key={r.id} className="flex items-center gap-3 rounded-2xl bg-tertiary/40 p-3">
            <Link href={`/profile/${r.requester.username}`} className="flex items-center gap-3 min-w-0 flex-1">
              {/* 2026-11-26 日次 #14: B1以前の任意ホストアバターを生<img>で描画していたため、
                  Avatar コンポーネント（allowlist ガード付き）に統一する。 */}
              <Avatar src={r.requester.avatarUrl} name={r.requester.displayName} size={40} />
              <div className="min-w-0">
                <div className="font-medium truncate">{r.requester.displayName}</div>
                <div className="text-xs text-muted truncate">@{r.requester.username}</div>
              </div>
            </Link>
            <button className="btn text-sm shrink-0" disabled={busyIds.has(r.id)} onClick={() => decide(r.id, "approve")}>承認</button>
            <button className="btn-ghost border border-app text-sm shrink-0" disabled={busyIds.has(r.id)} onClick={() => decide(r.id, "reject")}>拒否</button>
          </div>
        ))}
      </div>
      {moreError && <div className="text-sm text-red-400">{moreError}</div>}
      {!requestsError && hasMore && (
        <button onClick={loadMore} disabled={loadingMore} className="w-full py-2 text-sm text-muted hover:text-primary disabled:opacity-50">
          {loadingMore ? "読み込み中…" : "もっと見る"}
        </button>
      )}
    </div>
  );
}

function PostNotifySubscriptionsCard() {
  const { data: session } = useSession();
  const viewerId = (session?.user as any)?.id as string | undefined;
  const { data: subs, error: subsError, mutate, isLoading } = useSWR(
    viewerId ? ["/api/me/notify-subscriptions", viewerId] : null,
    strictFetcher,
    { shouldRetryOnError: false, dedupingInterval: 0 }
  );
  // B4 (2026-11-18 23:41): 解除 API はトグル式のため、連打で解除→再購読と
  // 反転する。解除ボタンごとに送信中ガードを付け、完了まで disabled にする。
  // 2026-12-12 連続スイープ 2341 #24: 行単位の集合にする (単一値共有だと
  // 他行の完了が実行中行のガードを外す)。
  const [unsubscribing, setUnsubscribing] = useState<Set<string>>(new Set());

  const unsubscribe = async (username: string) => {
    if (unsubscribing.has(username)) return;
    setUnsubscribing((prev) => new Set(prev).add(username));
    try {
      // 2026-12-13 連続スイープ 0741 #15: 解除専用の desired-state 指定。
      // 古い一覧からの再送でも再購読にならない。
      const res = await fetch(`/api/users/${username}/notify-posts`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "unsubscribe" }) });
      if (res.ok) await mutate().catch(() => {});
      else alert((await res.json().catch(() => ({}))).error || "通知の解除に失敗しました");
    } catch {
      // 2026-11-28 0741 #4: 従来は try/finally のみで、通信失敗時に
      // 未処理 reject になっていた。
      alert("通知の解除に失敗しました");
    } finally {
      setUnsubscribing((prev) => { const next = new Set(prev); next.delete(username); return next; });
    }
  };

  return (
    <div className="card space-y-3">
      <div>
        <div className="font-bold inline-flex items-center gap-2"><BellRing size={16} /> 投稿通知を受け取っているユーザー</div>
      </div>
      {subsError && <div className="text-sm text-red-400">購読一覧の読み込みに失敗しました<button className="underline ml-2" onClick={() => mutate()}>再読み込み</button></div>}
      {/* 2026-11-30 連続スイープ 2341 #7: 読込中は空メッセージを出さない。
          従来は data が undefined の間も「まだ購読しているユーザーはいません」と出た。 */}
      {isLoading && <div className="text-sm text-muted">読み込み中…</div>}
      {!subsError && !isLoading && (!Array.isArray(subs) || subs.length === 0) && <div className="text-sm text-muted">まだ購読しているユーザーはいません</div>}
      <div className="space-y-2">
        {/* 2026-11-29 連続スイープ 1541 #18: 非配列の成功ペイロードで描画が落ちないようガードする。 */}
        {(Array.isArray(subs) ? subs : []).map((u: any) => (
          <div key={u.id} className="flex items-center gap-3 rounded-2xl bg-tertiary/40 p-3">
            <Link href={`/profile/${u.username}`} className="flex items-center gap-3 min-w-0 flex-1">
              {/* 2026-11-26 日次 #14: B1以前の任意ホストアバターを生<img>で描画していたため、
                  Avatar コンポーネント（allowlist ガード付き）に統一する。 */}
              <Avatar src={u.avatarUrl} name={u.displayName} size={40} />
              <div className="min-w-0">
                <div className="font-medium truncate">{u.displayName}</div>
                <div className="text-xs text-muted truncate">@{u.username}</div>
              </div>
            </Link>
            <button type="button" onClick={() => unsubscribe(u.username)} disabled={unsubscribing.has(u.username)} className="text-xs text-muted hover:text-red-400 shrink-0 disabled:opacity-50">通知を解除</button>
          </div>
        ))}
      </div>
    </div>
  );
}

function DevicesTab() {
  // 2026-11-21 B2 (0741 #9): 失敗時に throw する strictFetcher を使う。
  // 従来の fetcher は !r.ok 時に undefined を返し、無言の空白になっていた。
  const { data: session } = useSession();
  const viewerId = (session?.user as any)?.id as string | undefined;
  const { data, error: sessionsError, mutate, isLoading } = useSWR(
    viewerId ? ["/api/me/sessions", viewerId] : null,
    strictFetcher,
    { shouldRetryOnError: false, dedupingInterval: 0 }
  );
  // 2026-11-29 連続スイープ 1541 #4: 端末一覧はカーソルページング付きの
  // { sessions, hasMore, nextCursor, nextCursorId } になった。旧配列の
  // キャッシュが残っていても描画できるよう両形に対応する。
  const sessions: any[] = Array.isArray(data) ? data : Array.isArray((data as any)?.sessions) ? (data as any).sessions : [];
  const hasMore = Array.isArray(data) ? false : Boolean((data as any)?.hasMore);
  const nextCursor = Array.isArray(data) ? null : (data as any)?.nextCursor ?? null;
  const nextCursorId = Array.isArray(data) ? null : (data as any)?.nextCursorId ?? null;
  const [extraSessions, setExtraSessions] = useState<any[]>([]);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState("");
  const [extraHasMore, setExtraHasMore] = useState<boolean | null>(null);
  const nextCursorRef = useRef<{ cursor: string | null; cursorId: string | null } | null>(null);
  // 2026-12-12 連続スイープ 2341 #16: ログアウトで読み直す前に飛行して
  // いた「もっと見る」の応答が削除済み行を復活させない世代トークン。
  const loadGenRef = useRef(0);
  const allSessions = (() => { const seen = new Set<string>(); return [...sessions, ...extraSessions].filter((s: any) => !seen.has(s.id) && (seen.add(s.id), true)); })();
  // 2026-11-29 連続スイープ 1541 #4: 2 ページ目以降のカーソルは ref に保持する。
  const effectiveCursor = nextCursorRef.current?.cursor ?? nextCursor;
  const effectiveCursorId = nextCursorRef.current?.cursorId ?? nextCursorId;
  const effectiveHasMore = extraHasMore ?? hasMore;

  const loadMore = async () => {
    if (!effectiveCursor || loadingMore) return;
    const gen = loadGenRef.current;
    setLoadingMore(true);
    setMoreError("");
    try {
      const q = new URLSearchParams({ cursor: effectiveCursor, ...(effectiveCursorId ? { cursorId: effectiveCursorId } : {}) });
      const res = await fetch(`/api/me/sessions?${q.toString()}`);
      if (!res.ok) throw new Error("failed");
      const page = await res.json();
      if (gen !== loadGenRef.current) return;
      setExtraSessions((prev) => {
        const existing = new Set([...sessions, ...prev].map((s: any) => s.id));
        return [...prev, ...(((page?.sessions as any[]) || []).filter((s: any) => !existing.has(s.id)))];
      });
      if (page?.hasMore && page?.nextCursor) {
        nextCursorRef.current = { cursor: page.nextCursor, cursorId: page.nextCursorId ?? null };
        setExtraHasMore(true);
      } else {
        nextCursorRef.current = null;
        setExtraHasMore(false);
      }
    } catch {
      if (gen === loadGenRef.current) setMoreError("追加の読み込みに失敗しました");
    } finally {
      if (gen === loadGenRef.current) setLoadingMore(false);
    }
  };

  // 2026-12-16 連続スイープ 0741 #3: アカウント切替時に追加ページ等の
  // ローカル state が旧アカウントのまま残らないよう破棄する。
  useEffect(() => {
    loadGenRef.current++;
    setExtraSessions([]);
    nextCursorRef.current = null;
    setExtraHasMore(null);
    setLoadingMore(false);
    setMoreError("");
  }, [viewerId]);
  const [loggingOutId, setLoggingOutId] = useState<string | null>(null);
  // 2026-12-10 日次 #16: 他のすべての端末をログアウトする一括操作。
  const [loggingOutAll, setLoggingOutAll] = useState(false);
  const [logoutAllError, setLogoutAllError] = useState("");

  const logoutAll = async () => {
    if (loggingOutAll) return;
    if (!confirm("他の端末をすべてログアウトしますか?この端末はログアウトされません。")) return;
    setLoggingOutAll(true);
    setLogoutAllError("");
    try {
      const res = await fetch("/api/me/sessions", { method: "DELETE" });
      if (res.ok) {
        loadGenRef.current++;
        setExtraSessions([]);
        nextCursorRef.current = null;
        setExtraHasMore(null);
        setLoadingMore(false);
        await mutate().catch(() => {});
      } else {
        const d = await res.json().catch(() => ({}));
        setLogoutAllError(d.error || "他の端末のログアウトに失敗しました");
      }
    } catch {
      setLogoutAllError("他の端末のログアウトに失敗しました。通信を確認してもう一度お試しください");
    } finally {
      setLoggingOutAll(false);
    }
  };

  const logout = async (id: string) => {
    // 2026-11-23 設定班 0741 #18: 送信中の端末 id で二重送信を防ぐ。
    // 従来は連打ガードが無く、2本の DELETE が並走して2本目が404になり
    // 「端末のログアウトに失敗しました」と誤表示されていた (実際は成功済み)。
    // 404 も成功扱いにする (既にログアウト済みの端末)。
    if (loggingOutId || loggingOutAll) return;
    if (!confirm("この端末をログアウトさせますか?")) return;
    setLoggingOutId(id);
    try {
      const res = await fetch(`/api/me/sessions/${id}`, { method: "DELETE" });
      if (res.ok || res.status === 404) {
        // 2026-11-29 連続スイープ 1541 #4: 追加ページも取り直す（削除済み行が残らないよう）。
        loadGenRef.current++;
        setExtraSessions([]);
        nextCursorRef.current = null;
        setExtraHasMore(null);
        setLoadingMore(false);
        await mutate().catch(() => {});
      }
      else alert((await res.json().catch(() => ({}))).error || "端末のログアウトに失敗しました");
    } catch {
      alert("端末のログアウトに失敗しました");
    } finally {
      setLoggingOutId(null);
    }
  };

  const describe = (ua: string | null) => {
    if (!ua) return "不明な端末";
    if (/iphone|ipad/i.test(ua)) return "iPhone / iPad";
    if (/android/i.test(ua)) return "Android端末";
    if (/mac os/i.test(ua)) return "Mac";
    if (/windows/i.test(ua)) return "Windows PC";
    return "その他の端末";
  };

  // 2026-11-30 連続スイープ 2341 #31: createdAt が不正な行は「不明」に
  // フォールバックする。従来は new Date(...).toLocaleString() を無条件に
  // 呼び "Invalid Date" が出た。
  const formatSessionDate = (value: any) => {
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? "不明" : d.toLocaleString("ja-JP");
  };

  return (
    <div className="card space-y-2">
      {sessionsError && <div className="text-sm text-red-400">端末一覧の読み込みに失敗しました。通信状況を確認して、設定を開き直してください。{/* 2026-11-30 連続スイープ 2341 #24: 再試行ボタンを付ける。従来は開き直すしかなかった。 */}<button className="underline ml-2" onClick={() => mutate()}>再試行する</button></div>}
      {/* 2026-11-30 連続スイープ 2341 #7: 読込中は空メッセージを出さない。
          従来は data が undefined の間も「ログイン中の端末はありません」と出た。 */}
      {isLoading && <div className="text-sm text-muted">読み込み中…</div>}
      {!sessionsError && !isLoading && allSessions.length === 0 && <div className="text-sm text-muted">ログイン中の端末はありません</div>}
      {/* 2026-12-10 日次 #16: 他の端末が1台でもあれば一括ログアウトを出す。
          現セッション（この端末）は残る。行ごとのログアウトと同型の confirm 付き。 */}
      {!sessionsError && !isLoading && allSessions.some((s: any) => !s.isCurrent) && (
        <button onClick={logoutAll} disabled={loggingOutAll || !!loggingOutId} className="text-sm text-red-400 hover:underline self-start disabled:opacity-50">
          {loggingOutAll ? "ログアウト中…" : "他の端末をすべてログアウト"}
        </button>
      )}
      {logoutAllError && <div className="text-sm text-red-400">{logoutAllError}</div>}
      {/* 2026-11-29 連続スイープ 1541 #18: 非配列の成功ペイロードで描画が落ちないようガードする。 */}
      {allSessions.map((s: any) => (
        <div key={s.id} className="flex items-center gap-3 p-2 rounded-lg bg-tertiary/40">
          {/iphone|ipad|android/i.test(s.userAgent || "") ? <Smartphone size={20} className="text-muted shrink-0" /> : <Monitor size={20} className="text-muted shrink-0" />}
          <div className="flex-1 min-w-0">
            <div className="text-sm font-medium flex items-center gap-2">
              {describe(s.userAgent)}
              {s.isCurrent && <span className="text-xs accent">この端末</span>}
            </div>
            <div className="text-xs text-muted">ログイン日時: {formatSessionDate(s.createdAt)}</div>
          </div>
          {/* 2026-11-30 連続スイープ 2341 #23: loggingOutId が立っている間は
              全行のログアウトボタンを無効化する。従来は実行中の行だけ無効で、
              他行は押しても無言で何も起きないデッドクリックになった。 */}
          {!s.isCurrent && (
            <button onClick={() => logout(s.id)} disabled={!!loggingOutId || loggingOutAll} className="text-muted hover:text-red-400 shrink-0 disabled:opacity-50" title="ログアウト">
              <LogOut size={16} />
            </button>
          )}
        </div>
      ))}
      {/* 2026-11-29 連続スイープ 1541 #4: 50 件を超える古いセッションも辿れる。 */}
      {moreError && <div className="text-sm text-red-400">{moreError}</div>}
      {effectiveHasMore && (
        <button onClick={loadMore} disabled={loadingMore} className="text-sm accent disabled:opacity-50">
          {loadingMore ? "読み込み中..." : "もっと見る"}
        </button>
      )}
    </div>
  );
}
