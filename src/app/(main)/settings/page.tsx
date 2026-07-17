"use client";
import { useEffect, useState } from "react";
import useSWR from "swr";
import Link from "next/link";
import { MessageSquare, Rss, LayoutGrid, Monitor, Smartphone, LogOut, Lock, UserRoundPlus } from "lucide-react";
import { compressImage } from "@/lib/upload";
import UserBadge from "@/components/UserBadge";

const fetcher = (url: string) => fetch(url).then((r) => r.json());

const THEMES = [
  { id: "dark", name: "ダーク(既定)", color: "#313338" },
  { id: "light", name: "ライト", color: "#FFFFFF" },
  { id: "midnight", name: "ミッドナイト", color: "#000000" },
  { id: "ocean", name: "オーシャン", color: "#0F1B2D" },
  { id: "forest", name: "フォレスト", color: "#1A2820" },
  { id: "rose", name: "ローズ", color: "#2D1B24" },
];

const UI_MODES = [
  { id: "discord", name: "サーバーモード", desc: "サーバー/チャンネル中心。サイドバーとボイスチャットを重視したレイアウト", icon: MessageSquare },
  { id: "x", name: "Xモード", desc: "Xに近いタイムライン体験。丸みや余白もX寄りに調整", icon: Rss },
  { id: "hybrid", name: "ハイブリッドモード(既定)", desc: "サーバーレール・タイムライン・DM全てを1画面に統合", icon: LayoutGrid },
];

export default function SettingsPage() {
  const { data: me, mutate } = useSWR("/api/me", fetcher);
  const [tab, setTab] = useState<"profile" | "appearance" | "uimode" | "password" | "privacy" | "notifications" | "devices">("profile");
  const [msg, setMsg] = useState("");

  const [displayName, setDisplayName] = useState("");
  const [bio, setBio] = useState("");
  const [avatarUrl, setAvatarUrl] = useState("");
  const [theme, setTheme] = useState("dark");
  const [accentColor, setAccentColor] = useState("#5865F2");
  const [uiMode, setUiMode] = useState("hybrid");
  const [isPrivate, setIsPrivate] = useState(false);
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [newPassword2, setNewPassword2] = useState("");
  const [notifyPrefs, setNotifyPrefs] = useState({
    notifyLikes: true,
    notifyReposts: true,
    notifyReplies: true,
    notifyMentions: true,
    notifyFollows: true,
  });

  useEffect(() => {
    if (me) {
      setDisplayName(me.displayName || "");
      setBio(me.bio || "");
      setAvatarUrl(me.avatarUrl || "");
      setTheme(me.theme || "dark");
      setAccentColor(me.accentColor || "#5865F2");
      setUiMode(me.uiMode || "hybrid");
      setIsPrivate(!!me.isPrivate);
      setNotifyPrefs({
        notifyLikes: me.notifyLikes !== false,
        notifyReposts: me.notifyReposts !== false,
        notifyReplies: me.notifyReplies !== false,
        notifyMentions: me.notifyMentions !== false,
        notifyFollows: me.notifyFollows !== false,
      });
      document.documentElement.className = me.theme || "dark";
      document.documentElement.style.setProperty("--accent", me.accentColor || "#5865F2");
    }
  }, [me]);

  const saveProfile = async () => {
    const res = await fetch("/api/me", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ displayName, bio, avatarUrl }),
    });
    if (res.ok) {
      setMsg("プロフィールを保存しました");
      mutate();
    }
  };

  const handleAvatarFile = async (file: File) => {
    const url = await compressImage(file, 1024, 0.92, "avatars");
    setAvatarUrl(url);
  };

  const saveAppearance = async () => {
    const res = await fetch("/api/me", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ theme, accentColor }),
    });
    if (res.ok) {
      setMsg("外観を保存しました");
      document.documentElement.className = theme;
      document.documentElement.style.setProperty("--accent", accentColor);
      localStorage.setItem("theme", theme);
      mutate();
    }
  };

  const saveUiMode = async (mode: string) => {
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
    }
  };

  const savePrivacy = async (nextPrivate: boolean) => {
    setIsPrivate(nextPrivate);
    const res = await fetch("/api/me", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ isPrivate: nextPrivate }),
    });
    if (res.ok) {
      setMsg(nextPrivate ? "鍵アカウントを有効化しました" : "鍵アカウントを解除しました");
      mutate();
    }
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
    const res = await fetch("/api/me", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ currentPassword, newPassword }),
    });
    const data = await res.json();
    if (!res.ok) setMsg(data.error || "変更失敗");
    else {
      setMsg("パスワードを変更しました");
      setCurrentPassword("");
      setNewPassword("");
      setNewPassword2("");
    }
  };

  const toggleNotifyPref = async (key: keyof typeof notifyPrefs) => {
    const next = { ...notifyPrefs, [key]: !notifyPrefs[key] };
    setNotifyPrefs(next);
    await fetch("/api/me", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ [key]: next[key] }),
    });
  };

  return (
    <div className="flex-1 overflow-y-auto p-6 max-w-3xl mx-auto w-full">
      <h1 className="text-2xl font-bold mb-6">設定</h1>
      <div className="flex gap-2 border-b border-app mb-6 flex-wrap">
        <TabBtn active={tab === "profile"} onClick={() => setTab("profile")}>プロフィール</TabBtn>
        <TabBtn active={tab === "appearance"} onClick={() => setTab("appearance")}>外観・テーマ</TabBtn>
        <TabBtn active={tab === "uimode"} onClick={() => setTab("uimode")}>UIモード</TabBtn>
        <TabBtn active={tab === "password"} onClick={() => setTab("password")}>パスワード</TabBtn>
        <TabBtn active={tab === "notifications"} onClick={() => setTab("notifications")}>通知</TabBtn>
        <TabBtn active={tab === "devices"} onClick={() => setTab("devices")}>ログイン中の端末</TabBtn>
        <TabBtn active={tab === "privacy"} onClick={() => setTab("privacy")}>プライバシー</TabBtn>
      </div>

      {msg && <div className="mb-4 p-2 rounded bg-green-500/20 text-green-400 text-sm">{msg}</div>}

      {tab === "profile" && (
        <div className="card space-y-4">
          <div className="flex items-center gap-3 p-3 rounded-2xl bg-tertiary/40">
            <div className="w-14 h-14 rounded-full accent-bg flex items-center justify-center text-white text-xl font-bold overflow-hidden">
              {avatarUrl ? <img src={avatarUrl} className="w-full h-full object-cover" alt="" /> : displayName?.[0] || me?.username?.[0]}
            </div>
            <div>
              <div className="font-medium inline-flex items-center gap-1.5">
                {displayName || me?.username}
                <UserBadge isPrivate={isPrivate} isVerified={me?.isVerified} isAdmin={me?.isAdmin} size={16} />
              </div>
              <div className="text-sm text-muted">@{me?.username}</div>
            </div>
          </div>
          <div>
            <label className="text-sm text-muted">ユーザー名 (変更不可)</label>
            <input className="input" value={me?.username || ""} disabled />
          </div>
          <div>
            <label className="text-sm text-muted">表示名</label>
            <input className="input" value={displayName} onChange={(e) => setDisplayName(e.target.value)} />
          </div>
          <div>
            <label className="text-sm text-muted">自己紹介</label>
            <textarea className="input min-h-[100px]" value={bio} onChange={(e) => setBio(e.target.value)} maxLength={300} />
          </div>
          <div>
            <label className="text-sm text-muted">アバター画像</label>
            <div className="flex items-center gap-3 mt-1">
              <div className="w-16 h-16 rounded-full accent-bg flex items-center justify-center text-white text-xl font-bold overflow-hidden">
                {avatarUrl ? <img src={avatarUrl} className="w-full h-full object-cover" alt="" /> : displayName?.[0]}
              </div>
              <input type="file" accept="image/*" onChange={(e) => e.target.files?.[0] && handleAvatarFile(e.target.files[0])} className="text-sm" />
            </div>
          </div>
          <button className="btn" onClick={saveProfile}>保存</button>
        </div>
      )}

      {tab === "appearance" && (
        <div className="card space-y-4">
          <div>
            <div className="font-bold mb-2">テーマ</div>
            <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
              {THEMES.map((t) => (
                <button key={t.id} onClick={() => setTheme(t.id)}
                  className={`p-3 rounded-lg border-2 text-left transition-all press-scale ${theme === t.id ? "border-[var(--accent)] animate-scale-in" : "border-transparent hover:border-app"}`}
                  style={{ background: t.color }}>
                  <div className="w-full h-16 rounded mb-2" style={{ background: t.color, border: "1px solid rgba(255,255,255,0.1)" }} />
                  <div className={`text-sm font-medium ${t.id === "light" ? "text-black" : "text-white"}`}>{t.name}</div>
                </button>
              ))}
            </div>
          </div>
          <div>
            <div className="font-bold mb-2">アクセントカラー</div>
            <div className="flex items-center gap-3 flex-wrap">
              <input type="color" value={accentColor} onChange={(e) => setAccentColor(e.target.value)} className="w-12 h-12 rounded cursor-pointer" />
              <input className="input flex-1 min-w-[180px]" value={accentColor} onChange={(e) => setAccentColor(e.target.value)} />
              <div className="flex gap-2">
                {["#5865F2", "#EB459E", "#57F287", "#FEE75C", "#ED4245", "#00B0FF"].map((c) => (
                  <button key={c} onClick={() => setAccentColor(c)} className="w-8 h-8 rounded-full border-2 border-app" style={{ background: c }} />
                ))}
              </div>
            </div>
          </div>
          <button className="btn" onClick={saveAppearance}>外観を保存</button>
        </div>
      )}

      {tab === "uimode" && (
        <div className="card space-y-3">
          <p className="text-sm text-muted mb-2">アプリ全体のレイアウトと体験を切り替えます。切替後は自動でリロードされます。</p>
          {UI_MODES.map((m) => {
            const Icon = m.icon;
            return (
              <button key={m.id} onClick={() => saveUiMode(m.id)}
                className={`w-full text-left p-4 rounded-lg border-2 flex items-start gap-3 transition-all press-scale ${uiMode === m.id ? "border-[var(--accent)] bg-[var(--accent)]/10 animate-scale-in" : "border-app hover:bg-tertiary"}`}>
                <Icon size={24} className={uiMode === m.id ? "accent" : "text-muted"} />
                <div>
                  <div className="font-bold">{m.name}</div>
                  <div className="text-sm text-muted">{m.desc}</div>
                </div>
              </button>
            );
          })}
        </div>
      )}

      {tab === "password" && (
        <div className="card space-y-3">
          <div className="text-sm text-muted">💡 パスワードを忘れそうな場合は、安全な場所にメモしておくことを推奨します。</div>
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
          <button className="btn" onClick={changePassword}>パスワードを変更</button>
        </div>
      )}

      {tab === "notifications" && (
        <div className="card space-y-1">
          <p className="text-sm text-muted mb-2">通知として受け取りたい種類を選べます。サーバー内のメッセージやDMは常に通知一覧の対象外です(@メンション時を除く)。</p>
          <NotifyToggle label="いいね・リアクション" checked={notifyPrefs.notifyLikes} onChange={() => toggleNotifyPref("notifyLikes")} />
          <NotifyToggle label="リツイート" checked={notifyPrefs.notifyReposts} onChange={() => toggleNotifyPref("notifyReposts")} />
          <NotifyToggle label="返信・コメント" checked={notifyPrefs.notifyReplies} onChange={() => toggleNotifyPref("notifyReplies")} />
          <NotifyToggle label="@メンション" checked={notifyPrefs.notifyMentions} onChange={() => toggleNotifyPref("notifyMentions")} />
          <NotifyToggle label="フォロー" checked={notifyPrefs.notifyFollows} onChange={() => toggleNotifyPref("notifyFollows")} />
        </div>
      )}

      {tab === "devices" && <DevicesTab />}

      {tab === "privacy" && (
        <div className="card space-y-4">
          <div className="flex items-start justify-between gap-4 p-3 rounded-2xl bg-tertiary/40">
            <div>
              <div className="font-medium inline-flex items-center gap-2"><Lock size={16} /> 鍵アカウント</div>
              <div className="text-sm text-muted mt-1">有効にすると、あなたをフォローしているユーザーだけがプロフィール投稿を見られます。</div>
            </div>
            <button type="button" role="switch" aria-checked={isPrivate} onClick={() => savePrivacy(!isPrivate)} className={`w-11 h-6 rounded-full relative transition-colors shrink-0 ${isPrivate ? "accent-bg" : "bg-tertiary"}`}>
              <span className={`absolute top-0.5 left-0.5 w-5 h-5 bg-white rounded-full transition-transform ${isPrivate ? "translate-x-5" : ""}`} />
            </button>
          </div>
          <div className="flex items-center justify-between p-3 rounded-2xl bg-tertiary/40">
            <div>
              <div className="font-medium">別アカウントを作成</div>
              <div className="text-sm text-muted mt-1">ログアウトせずに新規アカウントを作るためのページに移動します。</div>
            </div>
            <Link href="/register" className="btn inline-flex items-center gap-2"><UserRoundPlus size={16} /> 作成</Link>
          </div>
          <div>
            <p className="text-sm text-muted">ブロック・ミュートしているユーザーの一覧を管理できます。</p>
            <Link href="/settings/blocked" className="btn-ghost border border-app inline-block mt-3">ブロック/ミュート一覧を見る</Link>
          </div>
        </div>
      )}
    </div>
  );
}

function TabBtn({ active, children, onClick }: any) {
  return (
    <button onClick={onClick} className={`px-4 py-2 text-sm border-b-2 transition-colors whitespace-nowrap ${active ? "border-[var(--accent)] text-primary" : "border-transparent text-muted hover:text-primary"}`}>
      {children}
    </button>
  );
}

function NotifyToggle({ label, checked, onChange }: { label: string; checked: boolean; onChange: () => void }) {
  return (
    <div className="flex items-center justify-between py-2 border-b border-app last:border-b-0">
      <span className="text-sm">{label}</span>
      <button type="button" role="switch" aria-checked={checked} onClick={onChange} className={`w-11 h-6 rounded-full relative transition-colors shrink-0 ${checked ? "accent-bg" : "bg-tertiary"}`}>
        <span className={`absolute top-0.5 left-0.5 w-5 h-5 bg-white rounded-full transition-transform ${checked ? "translate-x-5" : ""}`} />
      </button>
    </div>
  );
}

function DevicesTab() {
  const { data: sessions, mutate } = useSWR("/api/me/sessions", fetcher);

  const logout = async (id: string) => {
    if (!confirm("この端末をログアウトさせますか?")) return;
    const res = await fetch(`/api/me/sessions/${id}`, { method: "DELETE" });
    if (res.ok) mutate();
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
      <p className="text-sm text-muted mb-2">現在ログイン中の端末の一覧です。見覚えのない端末はログアウトさせることができます。</p>
      {sessions?.length === 0 && <div className="text-sm text-muted">ログイン中の端末はありません</div>}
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
            <button onClick={() => logout(s.id)} className="text-muted hover:text-red-400 shrink-0" title="ログアウト">
              <LogOut size={16} />
            </button>
          )}
        </div>
      ))}
    </div>
  );
}
