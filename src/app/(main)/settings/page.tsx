"use client";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import useSWR from "swr";
import Link from "next/link";
import { MessageSquare, Rss, LayoutGrid, Monitor, Smartphone, LogOut, Lock, LockKeyhole, ImageIcon, EyeOff, Upload, AtSign, BellRing, UserPlus, Trash2, Activity } from "lucide-react";
import { compressImage } from "@/lib/upload";
import UserBadge from "@/components/UserBadge";
import MutedWordsManager from "@/components/MutedWordsManager";
import PostTrashTab from "@/components/PostTrashTab";
import SupportForm from "@/components/SupportForm";
import VerificationRequestCard from "@/components/VerificationRequestCard";
import ProfileBadgeShelf from "@/components/ProfileBadgeShelf";
import { BADGE_ICONS } from "@/components/badgeIcons";
import { getIllitBgmEnabled, setIllitBgmEnabled, getIllitBgmSong, setIllitBgmSong, notifyIllitBgmChanged, getIllitBgmVolume, setIllitBgmVolume, type IllitSongId } from "@/lib/illitBgm";
import { MUSIC_ARTISTS, getMusicSongsByArtist, isMusicSongPlayable, playableMusicSongs, type MusicArtistId } from "@/lib/musicLibrary";
import { jacketStyle, CoverImage } from "@/components/SongCover";
import { AVATAR_DECORATION_IDS, AVATAR_DECORATION_LABELS, BADGE_META, EQUIPPABLE_BADGE_IDS, MAX_EQUIPPED_BADGES } from "@/lib/badges";
import { SavedAccount, readSavedAccounts, removeSavedAccount, renameSavedAccount, saveAccount, activateSavedAccount, ensureSwitchToken, switchAccountWithPassword, getSwitchTokenStatus } from "@/lib/savedAccounts";
import Avatar from "@/components/Avatar";
import { isValidAccentColor } from "@/lib/validation";
import { isActivityHidden, setActivityHidden } from "@/lib/activity";
import { getUiSoundPrefs, setUiSoundPrefs, playUiSound, type UiSoundPrefs } from "@/lib/uiSounds";
import { isAllowedPostImageUrl } from "@/lib/imagekitUrl";

const fetcher = async (url: string) => {
  const r = await fetch(url);
  if (!r.ok) return undefined;
  return r.json();
};

// 2026-11-20 07:41 #6: 失敗時に throw する fetcher。フォロー申請一覧・
// 投稿通知の購読一覧で使い、API 失敗時に「ありません」と誤表示しない。
const strictFetcher = async (url: string) => {
  const r = await fetch(url);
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

export default function SettingsPage() {
  // 2026-11-22 1541 #2: /api/me は strictFetcher にする。従来の fetcher は
  // 失敗時に undefined を返し、読込前に「保存」を押すと空のプロフィールで
  // 全項目が上書きされた。失敗時は error を表示する。
  const { data: me, error: meError, mutate } = useSWR("/api/me", strictFetcher);
  // 2026-11-26 日次 #3: 鍵解除時の確認ダイアログで使う保留中のフォロー申請数。
  // FollowRequestsSection と同じキーなので SWR が共有し、追加のリクエストは出ない。
  const { data: followRequests } = useSWR("/api/follow-requests", strictFetcher);
  const [tab, setTab] = useState<"profile" | "appearance" | "uimode" | "password" | "privacy" | "notifications" | "devices" | "accounts" | "ai" | "support" | "trash">("profile");
  const mainScrollRef = useRef<HTMLElement>(null);
  // D4: Esc で設定を閉じる（閉じるボタンの ESC 表示どおり。/home へ戻る）。
  // 入力欄での Esc はブラウザ既定のままにするため、入力要素に
  // フォーカスがある時は閉じない。
  const router = useRouter();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      const el = document.activeElement as HTMLElement | null;
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable)) return;
      router.push("/home");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [router]);
  // D4: タブ切替時はスクロール位置を先頭に戻す（Discordと同じ。
  // 従来は .settings-page-main のスクロール位置がタブをまたいで
  // 持ち越され、別タブが途中から表示されていた）。
  useEffect(() => {
    mainScrollRef.current?.scrollTo({ top: 0 });
  }, [tab]);
  // 2026-11-21: ?tab=trash でゴミ箱タブを直接開ける (プロフィール画面の
  // 「ゴミ箱」リンク用)。2026-11-27 AI-UI第3波 3-4 (D-U3): ?tab=privacy
  // でもプライバシータブを直接開ける (通知のフォロー申請リンク用。
  // リンク側は別班が /settings?tab=privacy に変更する)。
  // useSearchParams は Suspense 境界が要るため、マウント時に
  // window.location.search を読む。
  useEffect(() => {
    const t = new URLSearchParams(window.location.search).get("tab");
    if (t === "trash") setTab("trash");
    else if (t === "privacy") setTab("privacy");
  }, []);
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
  const [reissuingUsername, setReissuingUsername] = useState("");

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
  // Discord風アクティビティ表示の公開設定 (localStorageのみ。DB変更なし)。
  const [hideActivity, setHideActivity] = useState(false);
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [newPassword2, setNewPassword2] = useState("");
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

  // Discord風アクティビティ表示の公開設定は localStorage のみ (SSRとの不一致を
  // 避けるためマウント後に読む)。
  useEffect(() => {
    setHideActivity(isActivityHidden());
  }, []);

  // 2026-11-20 07:41 #3: フォーム state は初回だけサーバー値で初期化する。
  // 従来は me が変わるたびに全項目を上書きしていたため、別タブでの保存
  // (mutate) で未保存の編集中内容が消えた。テーマ適用・端末キャッシュ等の
  // 副作用は毎回行う。
  const formInitializedRef = useRef(false);
  useEffect(() => {
    if (me) {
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
      }
      document.documentElement.className = me.theme || "dark";
      // 既存の不正な accentColor は --accent に入れない (無効な CSS 変数になるため)。
      document.documentElement.style.setProperty("--accent", isValidAccentColor(me.accentColor) ? me.accentColor : "#5865F2");
      saveAccount({ username: me.username, displayName: me.displayName, avatarUrl: me.avatarUrl });
      // 切替トークンが未発行の場合だけ再発行を試みる（トークンがある場合は
      // 再発行しない。他端末の未使用トークンを潰さないため）。
      ensureSwitchToken({ username: me.username, displayName: me.displayName, avatarUrl: me.avatarUrl });
      setSavedAccounts(readSavedAccounts());
    }
  }, [me]);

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
    const payload: any = { displayName, bio, location: profileLocation, website, birthday: birthday || null, xHandle: normalizeSocialHandle(xHandle), instagramHandle: normalizeSocialHandle(instagramHandle), customStatus, aiPersonaNotes, avatarDecoration, badges: equippedBadges };
    if (avatarUrl !== (me.avatarUrl || "")) payload.avatarUrl = avatarUrl;
    if (bannerUrl !== (me.bannerUrl || "")) payload.bannerUrl = bannerUrl;
    // 2026-11-26 日次 #17: ユーザー名変更はプロフィール保存と別リクエストにする。
    // 従来は1つのPATCHにまとめていたため、パスワード間違いでプロフィール側の
    // 変更も一緒に捨てられていた。先にプロフィールだけ保存し、成功したら
    // ユーザー名変更だけ別PATCHで送る。
    const newUsername = username.trim();
    const wantsRename = newUsername !== "" && newUsername !== me?.username;

    const res = await fetch("/api/me", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setMsg(`${data.error || "プロフィールの保存に失敗しました"}（ユーザー名の変更は行われていません）`);
      return;
    }
    if (!wantsRename) {
      setMsg("プロフィールを保存しました");
      mutate();
      return;
    }
    // ユーザー名変更だけ別PATCH。失敗してもプロフィール側は保存済みで、
    // メッセージで何が保存され何が保存されなかったか分かるようにする。
    const res2 = await fetch("/api/me", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: newUsername, currentPassword }),
    });
    const data2 = await res2.json().catch(() => ({}));
    if (!res2.ok) {
      setMsg(`プロフィールは保存しましたが、ユーザー名の変更に失敗しました（${data2.error || "変更できませんでした"}）。ユーザー名は変更されていません`);
      mutate();
      return;
    }
    // 2026-11-26 日次 #16: 改名成功時に旧名の保存済みアカウント行を新名へ移行する。
    const oldUsername = me.username;
    renameSavedAccount(oldUsername, newUsername);
    setSavedAccounts(readSavedAccounts());
    setCurrentPassword("");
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
    try {
      const url = await compressImage(file, 1024, 0.92, "avatars");
      setAvatarUrl(url);
    } catch {
      setMsg("アバター画像のアップロードに失敗しました");
    }
  };

  const handleBannerFile = async (file: File) => {
    try {
      const url = await compressImage(file, 1600, 0.9, "posts");
      setBannerUrl(url);
    } catch {
      setMsg("バナー画像のアップロードに失敗しました");
    }
  };

  const handleAiMemoFile = async (file: File) => {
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
    try {
      const res = await fetch("/api/me", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ aiPersonaNotes }),
      });
      if (res.ok) {
        setMsg("AI向けデータを保存しました");
        mutate();
      } else {
        setMsg("AI向けデータの保存に失敗しました");
      }
    } catch {
      setMsg("AI向けデータの保存に失敗しました");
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
      sessionStorage.setItem("xcord:preview:accent", nextAccent);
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

  // 2026-11-27 AI-UI第3波 3-4 (D-U1): 外観は変更したら自動で保存する
  // (下の useEffect で 600ms デバウンス)。「外観を保存」ボタンは廃止。
  // 検証ロジックは従来の saveAppearance と同じ (#RRGGBB 検証。
  // 不正な場合はテーマだけ保存する)。
  const appearanceSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const persistAppearance = async (nextTheme: string, nextAccent: string) => {
    applyAppearancePreview(nextTheme, nextAccent);
    // 2026-11-22 2341 #6: アクセントカラーの形式を保存前に検証する。
    // 従来は不正な値だとサーバーが 400 を返し、テーマ変更ごと失われていた。
    // 不正な場合はテーマだけ保存し、その旨を伝える。
    const accentOk = isValidAccentColor(nextAccent);
    try {
      const res = await fetch("/api/me", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(accentOk ? { theme: nextTheme, accentColor: nextAccent } : { theme: nextTheme }),
      });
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
      }
    } catch {
      // 2026-11-28 0741 #3: 従来は try/catch が無く、通信失敗時に
      // 未処理 reject になっていた。デバウンス呼び出し (void) のため
      // 呼び出し側でも拾えない。
      setMsg("外観の保存に失敗しました");
    }
  };
  // D-U1: テーマ／アクセント変更を 600ms デバウンスして自動 PATCH する。
  // me 読込前 (formInitializedRef が false) は保存しない。読込前に初期値
  // "dark" / "#5865F2" を送るとサーバー値を上書きする恐れがあるため
  // (saveProfile の me ガードと同じ理由)。サーバー値と同一の場合は送らない。
  useEffect(() => {
    if (!formInitializedRef.current || !me) return;
    if (theme === (me.theme || "dark") && accentColor === (me.accentColor || "#5865F2")) return;
    if (appearanceSaveTimerRef.current) clearTimeout(appearanceSaveTimerRef.current);
    appearanceSaveTimerRef.current = setTimeout(() => {
      void persistAppearance(theme, accentColor);
    }, 600);
    return () => {
      if (appearanceSaveTimerRef.current) clearTimeout(appearanceSaveTimerRef.current);
    };
  }, [theme, accentColor, me]);

  const saveUiMode = async (mode: string) => {
    const prev = uiMode;
    setUiMode(mode);
    const res = await fetch("/api/me", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ uiMode: mode }),
    });
    if (res.ok) {
      setMsg("UIモードを変更しました。反映のため画面をリロードします");
      mutate();
      setTimeout(() => location.reload(), 800);
    } else {
      setUiMode(prev);
      setMsg("表示モードの変更に失敗しました");
    }
  };

  const patchPrivacy = async (patch: { isPrivate?: boolean; hideOnlineStatus?: boolean }, successMessage: string) => {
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
      setMsg(successMessage);
      mutate();
    } else {
      setMsg("設定の変更に失敗しました");
    }
  };

  // 2026-11-26 日次 #3: 鍵解除時は保留中のフォロー申請が全件自動承認される
  // （サーバー側の仕様）。申請が 1 件でもある場合は件数を出して確認する。
  // 0 件なら確認なしでそのまま解除する。SWR の件数がまだ読めていない場合は
  // 直接 API から件数を取り直す。
  const togglePrivate = async () => {
    if (!isPrivate) {
      patchPrivacy({ isPrivate: true }, "鍵アカウントを有効化しました");
      return;
    }
    let pending = Array.isArray(followRequests) ? followRequests.length : -1;
    if (pending < 0) {
      // 2026-11-28 0741 #2: 申請数が確定できないときは解除を中断する
      // (フェイルクローズ)。従来は pending=0 として無言で確認を
      // スキップし、鍵解除が即実行されていた。
      try {
        const r = await fetch("/api/follow-requests");
        if (!r.ok) {
          setMsg("フォロー申請の件数を確認できませんでした。通信状態を確認してからもう一度お試しください");
          return;
        }
        const d = await r.json().catch(() => null);
        if (!Array.isArray(d)) {
          setMsg("フォロー申請の件数を確認できませんでした。通信状態を確認してからもう一度お試しください");
          return;
        }
        pending = d.length;
      } catch {
        setMsg("フォロー申請の件数を確認できませんでした。通信状態を確認してからもう一度お試しください");
        return;
      }
    }
    if (pending > 0 && !confirm(`鍵アカウントを解除すると、保留中のフォロー申請 ${pending} 件がすべて承認され、申請中の全員がフォロワーになります。解除しますか？`)) return;
    patchPrivacy({ isPrivate: false }, "鍵アカウントを解除しました");
  };

  const changePassword = async () => {
    if (newPassword !== newPassword2) {
      setMsg("新パスワードが一致しません");
      return;
    }
    if (newPassword.length < 6) {
      setMsg("6文字以上必要です");
      return;
    }
    if (changingPassword) return;
    setChangingPassword(true);
    try {
      const res = await fetch("/api/me", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) setMsg(data.error || "変更失敗");
      else {
        setMsg("パスワードを変更しました");
        setCurrentPassword("");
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
    const prev = notifyPrefs[key];
    const next = { ...notifyPrefs, [key]: !prev };
    setNotifyPrefs(next);
    const res = await fetch("/api/me", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ [key]: next[key] }),
    });
    if (!res.ok) {
      setNotifyPrefs({ ...notifyPrefs, [key]: prev });
      setMsg("通知設定の変更に失敗しました");
    }
  };

  const toggleNotifyBanner = async () => {
    const prev = notifyBanner;
    const next = !prev;
    setNotifyBanner(next);
    const res = await fetch("/api/me", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ notifyBanner: next }),
    });
    if (!res.ok) {
      setNotifyBanner(prev);
      setMsg("通知設定の変更に失敗しました");
    }
  };

  const changeSensitiveVisibility = async (next: "show" | "blur" | "hide") => {
    const prev = sensitiveVisibility;
    setSensitiveVisibility(next);
    const res = await fetch("/api/me", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sensitiveVisibility: next }),
    });
    if (!res.ok) {
      setSensitiveVisibility(prev);
      setMsg("センシティブ表示設定の変更に失敗しました");
    }
  };

  const forgetSavedAccount = (username: string) => {
    removeSavedAccount(username);
    setSavedAccounts(readSavedAccounts());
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
    location.href = "/home";
  };

  const quickSwitchAccount = async (accountUsername: string) => {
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
    location.href = "/home";
  };

  // 現在のアカウントの切替トークンが未発行の場合の再発行ボタン用。
  // 他アカウントのトークンはそのアカウントのセッションが無いと発行できないため、
  // 再発行ボタンは現在のアカウントの行にだけ出す。
  const reissueToken = async (accountUsername: string) => {
    setReissuingUsername(accountUsername);
    const ok = await ensureSwitchToken({ username: accountUsername, displayName: me?.displayName, avatarUrl: me?.avatarUrl });
    setReissuingUsername("");
    setSavedAccounts(readSavedAccounts());
    setMsg(ok ? "切り替えトークンを再発行しました" : "トークンの再発行に失敗しました。パスワードでログインし直してください");
  };

  return (
    <div className="settings-page-shell">
      <aside className="settings-page-sidebar">
        <div className="settings-page-sidebar-title">ユーザー設定</div>
        <div className="settings-page-sidebar-group">
          <div className="settings-page-sidebar-label">アカウント</div>
          <TabBtn active={tab === "profile"} onClick={() => setTab("profile")}>プロフィール</TabBtn>
          <TabBtn active={tab === "appearance"} onClick={() => setTab("appearance")}>外観・テーマ</TabBtn>
          <TabBtn active={tab === "uimode"} onClick={() => setTab("uimode")}>UIモード</TabBtn>
          <TabBtn active={tab === "password"} onClick={() => setTab("password")}>パスワード</TabBtn>
          <TabBtn active={tab === "trash"} onClick={() => setTab("trash")}>ゴミ箱</TabBtn>
        </div>
        <div className="settings-page-sidebar-group">
          <div className="settings-page-sidebar-label">アプリ設定</div>
          <TabBtn active={tab === "notifications"} onClick={() => setTab("notifications")}>通知</TabBtn>
          <TabBtn active={tab === "privacy"} onClick={() => setTab("privacy")}>プライバシー</TabBtn>
          <TabBtn active={tab === "devices"} onClick={() => setTab("devices")}>端末</TabBtn>
          <TabBtn active={tab === "accounts"} onClick={() => setTab("accounts")}>アカウント管理</TabBtn>
          <TabBtn active={tab === "ai"} onClick={() => setTab("ai")}>AIデータ</TabBtn>
          <TabBtn active={tab === "support"} onClick={() => setTab("support")}>サポート</TabBtn>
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
            <TabBtn active={tab === "profile"} onClick={() => setTab("profile")}>プロフィール</TabBtn>
            <TabBtn active={tab === "appearance"} onClick={() => setTab("appearance")}>外観・テーマ</TabBtn>
            <TabBtn active={tab === "uimode"} onClick={() => setTab("uimode")}>UIモード</TabBtn>
            <TabBtn active={tab === "password"} onClick={() => setTab("password")}>パスワード</TabBtn>
            <TabBtn active={tab === "trash"} onClick={() => setTab("trash")}>ゴミ箱</TabBtn>
            <TabBtn active={tab === "notifications"} onClick={() => setTab("notifications")}>通知</TabBtn>
            <TabBtn active={tab === "privacy"} onClick={() => setTab("privacy")}>プライバシー</TabBtn>
            <TabBtn active={tab === "devices"} onClick={() => setTab("devices")}>端末</TabBtn>
            <TabBtn active={tab === "accounts"} onClick={() => setTab("accounts")}>アカウント管理</TabBtn>
            <TabBtn active={tab === "ai"} onClick={() => setTab("ai")}>AIデータ</TabBtn>
            <TabBtn active={tab === "support"} onClick={() => setTab("support")}>サポート</TabBtn>
          </nav>
          <div className="settings-page-title-row">
            <div>
              {/* 2026-11-27 AI-UI第2波 2-5 (6-11): 本家Xと同じく見出しは「設定」だけにする。キッカー「Xcord」を削除。 */}
              <h1 className="text-2xl md:text-3xl font-black tracking-tight">設定</h1>
            </div>
            <Link href="/home" className="settings-back-btn" aria-label="設定を閉じる">
              <span>ESC</span>
              <span>×</span>
            </Link>
          </div>
          {msg && <div className="settings-toast mb-4">{msg}</div>}

          {tab === "profile" && (
        <div className="card space-y-4">
          <div className="overflow-hidden rounded-3xl border border-app bg-tertiary/40">
            {/* 2026-11-27 AI-UI第2波 2-5 (5-7): 未設定時は本家Xと同じ無地グレー。画像がある場合は従来どおり表示する。 */}
            <div className={`h-36 ${bannerUrl && isAllowedPostImageUrl(bannerUrl) ? "bg-gradient-to-r from-purple-600 to-blue-600" : "bg-tertiary"}`} style={{ backgroundImage: bannerUrl && isAllowedPostImageUrl(bannerUrl) ? `url(${bannerUrl})` : undefined, backgroundSize: "cover", backgroundPosition: "center" }} />
            <div className="px-4 pb-4">
              <div className="flex items-end gap-3 -mt-8">
                <div className="relative w-16 h-16 shrink-0">
                  {avatarDecoration && <span aria-hidden className={`avatar-deco avatar-deco-${avatarDecoration}`} />}
                  <div className="relative w-16 h-16 rounded-full accent-bg border-4 border-primary flex items-center justify-center text-white text-xl font-bold overflow-hidden">
                    {avatarUrl && isAllowedPostImageUrl(avatarUrl) ? <img loading="lazy" src={avatarUrl} className="w-full h-full object-cover" alt="" /> : displayName?.[0] || me?.username?.[0]}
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
                <div className="text-xs text-muted mt-1 inline-flex items-center gap-1"><AtSign size={12} /> 英小文字・数字・_ の3〜20文字</div>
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
            <input type="password" className="input" value={currentPassword} onChange={(e) => setCurrentPassword(e.target.value)} placeholder="ユーザー名を変えない場合は空でOK" />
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
            <ProfileImagePicker preview={avatarUrl} fallbackText={displayName?.[0] || me?.username?.[0] || "?"} onFileSelect={handleAvatarFile} rounded="rounded-full" buttonLabel="アバターを選択" helperText="タップして画像を選択" />
          </div>
          <div>
            <label className="text-sm text-muted">プロフィールヘッダー画像</label>
            <ProfileImagePicker preview={bannerUrl} fallbackText="ヘッダー未設定" onFileSelect={handleBannerFile} rounded="rounded-2xl" buttonLabel="ヘッダーを選択" helperText="白いファイル選択UIは表示しません" wide />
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
          <button className="btn" onClick={saveProfile} disabled={savingProfile || !me}>保存</button>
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
                    onClick={() => setBgmArtist("all")}
                    aria-pressed={bgmArtist === "all"}
                    className={`px-3 py-2 rounded-full text-sm font-bold ${bgmArtist === "all" ? "bg-[var(--accent)] text-white" : "border border-app hover:bg-tertiary"}`}
                  >
                    {bgmArtist === "all" ? "✓ " : ""}すべて
                  </button>
                  {MUSIC_ARTISTS.map((a) => (
                    <button
                      key={a.id}
                      onClick={() => setBgmArtist(a.id)}
                      aria-pressed={bgmArtist === a.id}
                      className={`px-3 py-2 rounded-full text-sm font-bold ${bgmArtist === a.id ? "text-white" : "border border-app hover:bg-tertiary"}`}
                      style={bgmArtist === a.id ? { background: a.gradient } : undefined}
                    >
                      {bgmArtist === a.id ? "✓ " : ""}{a.name}
                    </button>
                  ))}
                </div>
                <div className="grid grid-cols-2 gap-2 mt-2.5 max-h-96 overflow-y-auto pr-1">
                  {(bgmArtist === "all" ? playableMusicSongs() : getMusicSongsByArtist(bgmArtist).filter(isMusicSongPlayable)).map((s) => (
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
              <button key={m.id} onClick={() => saveUiMode(m.id)} aria-pressed={uiMode === m.id} className={`w-full text-left p-4 rounded-lg border-2 flex items-start gap-3 transition-all press-scale ${uiMode === m.id ? "border-[var(--accent)] bg-[var(--accent)]/10 animate-scale-in" : "border-app hover:bg-tertiary"}`}>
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
            <input type="password" className="input" value={currentPassword} onChange={(e) => setCurrentPassword(e.target.value)} />
          </div>
          <div>
            <label className="text-sm text-muted">新しいパスワード</label>
            <input type="password" className="input" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} />
          </div>
          <div>
            <label className="text-sm text-muted">新しいパスワード (確認)</label>
            <input type="password" className="input" value={newPassword2} onChange={(e) => setNewPassword2(e.target.value)} />
          </div>
          <button className="btn" onClick={changePassword} disabled={changingPassword}>パスワードを変更</button>
        </div>
      )}

      {tab === "notifications" && (
        <div className="space-y-4">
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
            <NotifyToggle label="グループの招待・管理人" checked={notifyPrefs.notifyGroups} onChange={() => toggleNotifyPref("notifyGroups")} />
            <NotifyToggle label="伝言ゲームの開催" checked={notifyPrefs.notifyGameHosted} onChange={() => toggleNotifyPref("notifyGameHosted")} />
            <NotifyToggle label="全体通知（管理者からのお知らせ）" checked={notifyPrefs.notifyAnnouncement} onChange={() => toggleNotifyPref("notifyAnnouncement")} />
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
          <button className="btn" onClick={saveAiProfile} disabled={!me}>AIデータを保存</button>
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

      {tab === "devices" && <DevicesTab />}

      {tab === "trash" && <PostTrashTab />}

      {tab === "privacy" && (
        <div className="card space-y-4">
          <div className="flex items-start justify-between gap-4 p-3 rounded-2xl bg-tertiary/40">
            <div>
              <div className="font-medium inline-flex items-center gap-2"><Lock size={16} /> 鍵アカウント</div>
              <div className="text-sm text-muted mt-1">解除すると、保留中のフォロー申請はすべて承認されます。</div>
            </div>
            <button type="button" role="switch" aria-checked={isPrivate} onClick={() => togglePrivate()} className={`w-11 h-6 rounded-full relative transition-colors shrink-0 ${isPrivate ? "accent-bg" : "bg-tertiary"}`}>
              <span className={`absolute top-0.5 left-0.5 w-5 h-5 bg-white rounded-full transition-transform ${isPrivate ? "translate-x-5" : ""}`} />
            </button>
          </div>
          <div className="flex items-start justify-between gap-4 p-3 rounded-2xl bg-tertiary/40">
            <div>
              <div className="font-medium inline-flex items-center gap-2"><EyeOff size={16} /> オンライン表示を隠す</div>
            </div>
            <button type="button" role="switch" aria-checked={hideOnlineStatus} onClick={() => patchPrivacy({ hideOnlineStatus: !hideOnlineStatus }, !hideOnlineStatus ? "オンライン表示を非表示にしました" : "オンライン表示を公開しました")} className={`w-11 h-6 rounded-full relative transition-colors shrink-0 ${hideOnlineStatus ? "accent-bg" : "bg-tertiary"}`}>
              <span className={`absolute top-0.5 left-0.5 w-5 h-5 bg-white rounded-full transition-transform ${hideOnlineStatus ? "translate-x-5" : ""}`} />
            </button>
          </div>
          <div className="flex items-start justify-between gap-4 p-3 rounded-2xl bg-tertiary/40">
            <div>
              <div className="font-medium inline-flex items-center gap-2"><Activity size={16} /> アクティビティを公開しない</div>
              <div className="text-sm text-muted mt-1">アクティビティを他のユーザーに表示しない</div>
            </div>
            <button type="button" role="switch" aria-checked={hideActivity} onClick={() => { const next = !hideActivity; setHideActivity(next); setActivityHidden(next); }} className={`w-11 h-6 rounded-full relative transition-colors shrink-0 ${hideActivity ? "accent-bg" : "bg-tertiary"}`}>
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
                <input type="password" className="input" value={switchPassword} onChange={(e) => setSwitchPassword(e.target.value)} placeholder="パスワード" />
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
                      disabled={isSwitching}
                      className="flex items-center gap-3 min-w-0 flex-1 text-left"
                    >
                      <div className="w-11 h-11 rounded-full accent-bg overflow-hidden flex items-center justify-center text-white font-bold shrink-0">
                        {/* B1以前の任意ホストアバターは描画せずイニシャルに落とす。 */}
                        {account.avatarUrl && isAllowedPostImageUrl(account.avatarUrl) ? <img loading="lazy" src={account.avatarUrl} alt="" className="w-full h-full object-cover" /> : account.displayName?.[0] || account.username[0]?.toUpperCase()}
                      </div>
                      <div className="min-w-0">
                        <div className="font-medium truncate">{account.displayName || account.username}</div>
                        <div className="text-xs text-muted truncate">
                          @{account.username}
                          {tokenStatus === "valid" ? (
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
                        disabled={reissuingUsername === account.username}
                        className="text-xs accent hover:underline shrink-0"
                      >
                        {reissuingUsername === account.username ? "再発行中…" : "トークンを再発行"}
                      </button>
                    )}
                    <button type="button" onClick={() => forgetSavedAccount(account.username)} className="text-xs text-muted hover:text-red-400 shrink-0">端末から削除</button>
                  </div>
                );
              })}
            </div>
          </div>
          <RecoveryCodeCard />
          <DeleteAccountCard username={me?.username} />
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

function TabBtn({ active, children, onClick }: any) {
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
  rounded,
  buttonLabel,
  helperText,
  wide = false,
}: {
  preview: string;
  fallbackText: string;
  onFileSelect: (file: File) => void | Promise<void>;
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
          <div className={`h-36 w-full ${showPreview ? "bg-gradient-to-r from-purple-600 to-blue-600" : "bg-tertiary"} ${rounded}`} style={showPreview ? { backgroundImage: `url(${preview})`, backgroundSize: "cover", backgroundPosition: "center" } : undefined}>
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
      {helperText && <div className="text-xs text-muted">{helperText}</div>}
    </div>
  );
}

function RecoveryCodeCard() {
  // C4: アカウント復旧コードの発行。ログイン中に発行しておく使い捨てコード
  // (7 日有効・1 回限り)。平文はこの画面でのみ一度だけ表示する。
  const [code, setCode] = useState<string | null>(null);
  const [expiresAt, setExpiresAt] = useState<string | null>(null);
  const [issuing, setIssuing] = useState(false);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);

  const issue = async () => {
    if (!confirm("新しい復旧コードを発行しますか?以前のコードは使えなくなります。")) return;
    setIssuing(true);
    setError("");
    try {
      const res = await fetch("/api/account-recovery/token", { method: "POST" });
      const d = await res.json();
      if (!res.ok) throw new Error(d.error || "発行に失敗しました");
      setCode(d.recoveryCode);
      setExpiresAt(d.expiresAt);
      setCopied(false);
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
      <button className="btn" onClick={issue} disabled={issuing}>{issuing ? "発行中..." : "復旧コードを発行"}</button>
    </div>
  );
}

function DeleteAccountCard({ username }: { username?: string | null }) {
  // アカウント削除。削除 API (DELETE /api/me) はパスワード確認付きで、
  // 投稿・DM・フォロー・通知・セッション等をすべて連鎖削除する。
  // 削除後は復旧ページへ移動する (signOut はしない。/recover が古い JWT
  // Cookie を鍵に復旧するため、Cookie を消すと復旧できなくなる)。
  const router = useRouter();
  const [password, setPassword] = useState("");
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState(false);

  const remove = async () => {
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
      // 削除 API が無効化済み)。
      if (username) removeSavedAccount(username);
      setDone(true);
      setTimeout(() => router.replace("/recover"), 1200);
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
        <input type="password" className="input" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="パスワード" autoComplete="current-password" />
      </div>
      {error && <div className="text-sm text-red-400">{error}</div>}
      <button className="btn-ghost border border-red-500/50 text-red-400" onClick={remove} disabled={deleting}>{deleting ? "削除中..." : "アカウントを削除する"}</button>
    </div>
  );
}

function FollowRequestsSection() {
  // B5: 鍵アカウントへのフォロー申請一覧。承認すると初めて Follow が作られる。
  const { data: requests, error: requestsError, mutate } = useSWR("/api/follow-requests", strictFetcher);
  const [busyId, setBusyId] = useState<string | null>(null);

  const decide = async (id: string, action: "approve" | "reject") => {
    // 2026-11-23 設定班 0741 #15 / 2341 #2 (同一原因のため1件として修正):
    // try/finally 化し、通信失敗でも busyId が戻るようにする。従来は
    // fetch が reject すると該当行の承認/拒否ボタンが再読込まで押せなかった。
    setBusyId(id);
    try {
      const res = await fetch(`/api/follow-requests/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      if (res.ok) mutate();
      else alert((await res.json().catch(() => ({}))).error || "処理に失敗しました");
    } catch {
      alert("通信に失敗しました。もう一度お試しください");
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="card space-y-3">
      <div>
        <div className="font-bold inline-flex items-center gap-2"><UserPlus size={16} /> フォロー申請</div>
        <div className="text-sm text-muted mt-1">鍵アカウントへのフォロー申請です。承認するまで相手はフォロワーにならず、投稿も見られません。</div>
      </div>
      {requestsError && <div className="text-sm text-red-400">フォロー申請の読み込みに失敗しました<button className="underline ml-2" onClick={() => mutate()}>再読み込み</button></div>}
      {!requestsError && (!requests || requests.length === 0) && <div className="text-sm text-muted">承認待ちの申請はありません</div>}
      <div className="space-y-2">
        {requests?.map((r: any) => (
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
            <button className="btn text-sm shrink-0" disabled={busyId === r.id} onClick={() => decide(r.id, "approve")}>承認</button>
            <button className="btn-ghost border border-app text-sm shrink-0" disabled={busyId === r.id} onClick={() => decide(r.id, "reject")}>拒否</button>
          </div>
        ))}
      </div>
    </div>
  );
}

function PostNotifySubscriptionsCard() {
  const { data: subs, error: subsError, mutate } = useSWR("/api/me/notify-subscriptions", strictFetcher);
  // B4 (2026-11-18 23:41): 解除 API はトグル式のため、連打で解除→再購読と
  // 反転する。解除ボタンごとに送信中ガードを付け、完了まで disabled にする。
  const [unsubscribing, setUnsubscribing] = useState<string | null>(null);

  const unsubscribe = async (username: string) => {
    if (unsubscribing === username) return;
    setUnsubscribing(username);
    try {
      const res = await fetch(`/api/users/${username}/notify-posts`, { method: "POST" });
      if (res.ok) mutate();
      else alert((await res.json().catch(() => ({}))).error || "通知の解除に失敗しました");
    } catch {
      // 2026-11-28 0741 #4: 従来は try/finally のみで、通信失敗時に
      // 未処理 reject になっていた。
      alert("通知の解除に失敗しました");
    } finally {
      setUnsubscribing(null);
    }
  };

  return (
    <div className="card space-y-3">
      <div>
        <div className="font-bold inline-flex items-center gap-2"><BellRing size={16} /> 投稿通知を受け取っているユーザー</div>
      </div>
      {subsError && <div className="text-sm text-red-400">購読一覧の読み込みに失敗しました<button className="underline ml-2" onClick={() => mutate()}>再読み込み</button></div>}
      {!subsError && subs?.length === 0 && <div className="text-sm text-muted">まだ購読しているユーザーはいません</div>}
      <div className="space-y-2">
        {subs?.map((u: any) => (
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
            <button type="button" onClick={() => unsubscribe(u.username)} disabled={unsubscribing === u.username} className="text-xs text-muted hover:text-red-400 shrink-0 disabled:opacity-50">通知を解除</button>
          </div>
        ))}
      </div>
    </div>
  );
}

function DevicesTab() {
  // 2026-11-21 B2 (0741 #9): 失敗時に throw する strictFetcher を使う。
  // 従来の fetcher は !r.ok 時に undefined を返し、無言の空白になっていた。
  const { data: sessions, error: sessionsError, mutate } = useSWR("/api/me/sessions", strictFetcher);

  const [loggingOutId, setLoggingOutId] = useState<string | null>(null);

  const logout = async (id: string) => {
    // 2026-11-23 設定班 0741 #18: 送信中の端末 id で二重送信を防ぐ。
    // 従来は連打ガードが無く、2本の DELETE が並走して2本目が404になり
    // 「端末のログアウトに失敗しました」と誤表示されていた (実際は成功済み)。
    // 404 も成功扱いにする (既にログアウト済みの端末)。
    if (loggingOutId) return;
    if (!confirm("この端末をログアウトさせますか?")) return;
    setLoggingOutId(id);
    try {
      const res = await fetch(`/api/me/sessions/${id}`, { method: "DELETE" });
      if (res.ok || res.status === 404) mutate();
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

  return (
    <div className="card space-y-2">
      {sessionsError && <div className="text-sm text-red-400">端末一覧の読み込みに失敗しました。通信状況を確認して、設定を開き直してください。</div>}
      {!sessionsError && sessions?.length === 0 && <div className="text-sm text-muted">ログイン中の端末はありません</div>}
      {sessions?.map((s: any) => (
        <div key={s.id} className="flex items-center gap-3 p-2 rounded-lg bg-tertiary/40">
          {/iphone|ipad|android/i.test(s.userAgent || "") ? <Smartphone size={20} className="text-muted shrink-0" /> : <Monitor size={20} className="text-muted shrink-0" />}
          <div className="flex-1 min-w-0">
            <div className="text-sm font-medium flex items-center gap-2">
              {describe(s.userAgent)}
              {s.isCurrent && <span className="text-xs accent">この端末</span>}
            </div>
            <div className="text-xs text-muted">ログイン日時: {new Date(s.createdAt).toLocaleString("ja-JP")}</div>
          </div>
          {!s.isCurrent && (
            <button onClick={() => logout(s.id)} disabled={loggingOutId === s.id} className="text-muted hover:text-red-400 shrink-0 disabled:opacity-50" title="ログアウト">
              <LogOut size={16} />
            </button>
          )}
        </div>
      ))}
    </div>
  );
}
