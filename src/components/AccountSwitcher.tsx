"use client";
import { useEffect, useRef, useState } from "react";
import { signOut } from "next-auth/react";
import Link from "next/link";
import { Check, LogOut, Plus, UserPlus, MoreHorizontal, Keyboard } from "lucide-react";
import Avatar from "./Avatar";
import UserBadge from "./UserBadge";
import {
  SavedAccount,
  activateSavedAccount,
  readSavedAccounts,
  removeSavedAccount,
} from "@/lib/savedAccounts";

// X風のアカウント切り替えメニュー。サイドバーのアカウントパネルを押すと
// ポップオーバーが開き、保存済みアカウントへのワンタップ切り替え、
// 既存アカウントの追加、新規アカウント作成、ログアウトができる。
// 切り替え用の短命トークンの発行・検証は /api/account-switch 側で行う。
// パスワードやセッショントークン本体は localStorage に保存しない。
export default function AccountSwitcher({
  me,
  session,
  compact,
}: {
  me: any;
  session: any;
  compact: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [accounts, setAccounts] = useState<SavedAccount[]>([]);
  const [switching, setSwitching] = useState("");
  const [error, setError] = useState("");
  const panelRef = useRef<HTMLDivElement>(null);

  const currentUsername = me?.username || session?.user?.name || "";

  useEffect(() => {
    if (open) setAccounts(readSavedAccounts());
  }, [open ]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    const onClick = (e: MouseEvent) => {
      if (panelRef.current && !panelRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onClick);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onClick);
    };
  }, [open ]);

  const others = accounts.filter((a) => a.username !== currentUsername);

  const switchTo = async (username: string) => {
    setError("");
    setSwitching(username);
    const result = await activateSavedAccount(username);
    setSwitching("");
    if (!result.ok) {
      setError(result.error || "切り替えに失敗しました");
      setAccounts(readSavedAccounts());
      return;
    }
    window.location.href = "/home";
  };

  const forget = (username: string) => {
    removeSavedAccount(username);
    setAccounts(readSavedAccounts());
  };

  // ログアウト: 先にサーバー側の LoginSession 行を消してから Cookie を消す。
  // JWT だけだと盗まれたトークンが 30 日使えてしまうため、行の削除が本体。
  // API が失敗してもログアウトは続ける。
  const logout = async () => {
    setOpen(false);
    await fetch("/api/auth/logout", { method: "POST" }).catch(() => {});
    signOut({ callbackUrl: "/login" });
  };

  return (
    <div ref={panelRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className={`w-full border-t border-app p-3 flex items-center gap-2.5 text-left hover:bg-tertiary/60 transition-colors ${compact ? "mx-0" : "mx-2 mb-2 rounded-2xl border"}`}
        aria-label="アカウントを切り替える"
        aria-expanded={open}
      >
        <Avatar src={me?.avatarUrl || session?.user?.image} name={me?.displayName || session?.user?.name} size={38} className="shrink-0" />
        <span className={`flex-1 text-sm truncate min-w-0 text-left ${compact ? "hidden xl:block" : ""}`}>
          <span className="font-bold text-primary truncate inline-flex items-center gap-1">
            {me?.displayName || session?.user?.name}
            <UserBadge isVerified={me?.isVerified ?? (session?.user as any)?.isVerified} isAdmin={session?.user?.isAdmin} size={14} />
          </span>
          <span className="block text-muted text-xs truncate">@{currentUsername}</span>
        </span>
        <span className={`text-muted shrink-0 ${compact ? "hidden xl:flex" : ""}`}>
          <MoreHorizontal size={18} />
        </span>
      </button>

      {open && (
        <div className="absolute bottom-[calc(100%+8px)] left-0 z-50 w-[300px] max-w-[86vw] card !p-2 shadow-2xl animate-fade-up">
          <div className="px-3 pt-2 pb-1 text-xs font-bold text-muted">アカウントを切り替える</div>

          {/* 現在のアカウント */}
          <div className="flex items-center gap-3 px-3 py-2.5 rounded-xl bg-tertiary/50">
            <Avatar src={me?.avatarUrl || session?.user?.image} name={me?.displayName || session?.user?.name} size={38} className="shrink-0" />
            <div className="flex-1 min-w-0 text-sm">
              <div className="font-bold text-primary truncate inline-flex items-center gap-1">
                {me?.displayName || session?.user?.name}
                <UserBadge isVerified={me?.isVerified ?? (session?.user as any)?.isVerified} isAdmin={session?.user?.isAdmin} size={14} />
              </div>
              <div className="text-muted text-xs truncate">@{currentUsername}</div>
            </div>
            <Check size={18} className="accent shrink-0" />
          </div>

          {/* 保存済みの別アカウント */}
          {others.map((a) => (
            <div key={a.username} className="flex items-center gap-2 px-1 py-1">
              <button
                type="button"
                onClick={() => (a.switchToken ? switchTo(a.username) : (window.location.href = `/login?add=1&username=${encodeURIComponent(a.username)}`))}
                disabled={switching !== "" && switching !== a.username}
                className="flex flex-1 min-w-0 items-center gap-3 px-2 py-2 rounded-xl hover:bg-tertiary transition-colors text-left disabled:opacity-50"
              >
                <Avatar src={a.avatarUrl} name={a.displayName || a.username} size={38} className="shrink-0" />
                <span className="flex-1 min-w-0 text-sm">
                  <span className="block font-bold text-primary truncate">{a.displayName || a.username}</span>
                  <span className="block text-muted text-xs truncate">
                    @{a.username}
                    {a.switchToken ? (switching === a.username ? " ・切り替え中…" : " ・タップで切り替え") : " ・タップしてパスワードでログイン"}
                  </span>
                </span>
              </button>
              <button
                type="button"
                onClick={() => forget(a.username)}
                className="text-xs text-muted hover:text-red-400 shrink-0 px-1"
                title="この端末から削除"
              >
                削除
              </button>
            </div>
          ))}

          {error && <div className="mx-2 my-1 text-xs p-2 rounded-lg bg-red-500/15 text-red-400">{error}</div>}

          <div className="border-t border-app mt-1 pt-1">
            <Link
              href="/login?add=1"
              className="flex items-center gap-3 px-3 py-2.5 rounded-xl hover:bg-tertiary transition-colors text-sm font-medium"
            >
              <Plus size={18} className="text-muted shrink-0" />
              既存のアカウントを追加
            </Link>
            <Link
              href="/register?add=1"
              className="flex items-center gap-3 px-3 py-2.5 rounded-xl hover:bg-tertiary transition-colors text-sm font-medium"
            >
              <UserPlus size={18} className="text-muted shrink-0" />
              新しいアカウントを作成
            </Link>
            <button
              type="button"
              onClick={() => { setOpen(false); window.dispatchEvent(new CustomEvent("app:shortcuts-open")); }}
              className="w-full flex items-center gap-3 px-3 py-2.5 rounded-xl hover:bg-tertiary transition-colors text-sm font-medium"
            >
              <Keyboard size={18} className="text-muted shrink-0" />
              ショートカット一覧
            </button>
            <button
              type="button"
              onClick={logout}
              className="w-full flex items-center gap-3 px-3 py-2.5 rounded-xl hover:bg-red-500/10 transition-colors text-sm font-medium text-red-400"
            >
              <LogOut size={18} className="shrink-0" />
              ログアウト
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
