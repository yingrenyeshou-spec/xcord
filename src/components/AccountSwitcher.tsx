"use client";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { signOut } from "next-auth/react";
import Link from "next/link";
import { Check, LogOut, Plus, UserPlus, MoreHorizontal, Keyboard } from "lucide-react";
import Avatar from "./Avatar";
import UserBadge from "./UserBadge";
import { detachPushForLogout } from "@/lib/pushClient";
import {
  SavedAccount,
  activateSavedAccount,
  ensureSwitchToken,
  getSwitchTokenStatus,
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
  inline = false,
  onNavigate,
}: {
  me: any;
  session: any;
  compact: boolean;
  /** true: ボタン無しでメニュー本体をその場に常時表示する (スマホの「もっと見る」内で使う)。 */
  inline?: boolean;
  /** inline 時、リンクを押した後に親のメニューを閉じるためのコールバック。 */
  onNavigate?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [accounts, setAccounts] = useState<SavedAccount[]>([]);
  const [switching, setSwitching] = useState("");
  // 2026-12-15 連続スイープ 0741 #8: 端末削除中の行を無効化する。
  const [removing, setRemoving] = useState("");
  const [error, setError] = useState("");
  // 切り替え失敗の種類（401=期限切れ / 403=別端末）と対象ユーザー名。
  // 期限切れ・別端末のときはパスワードでのログインへ誘導するリンクを出す。
  const [errorKind, setErrorKind] = useState<"" | "expired" | "other-device" | "generic">("");
  const [errorUsername, setErrorUsername] = useState("");
  const panelRef = useRef<HTMLDivElement>(null);
  // inline のときは常に開いた状態 (トリガーボタン・ポップオーバーは使わない)。
  const panelOpen = inline || open;

  const currentUsername = me?.username || session?.user?.name || "";

  useEffect(() => {
    if (panelOpen) {
      setAccounts(readSavedAccounts());
      // 現在のアカウントの切替トークンが未発行なら、表示時に再発行を試みる。
      // （ensureSwitchToken はトークンがある場合は何もしない。）
      if (currentUsername) {
        ensureSwitchToken({ username: currentUsername, displayName: me?.displayName, avatarUrl: me?.avatarUrl })
          .then(() => setAccounts(readSavedAccounts()))
          .catch(() => {});
      }
    }
  }, [panelOpen]);

  useEffect(() => {
    if (!open || inline) return;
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
  }, [open, inline]);

  const others = accounts.filter((a) => a.username !== currentUsername);

  const switchTo = async (username: string) => {
    // 2026-12-13 日次 #低c: 切替中の二重タップで activate を二重に
    // 走らせない (トークンのローテーション競合を防ぐ)。
    // #8: 削除中の行へのタップも activate×revoke 競合になるため弾く。
    if (switching || removing) return;
    setError("");
    setErrorKind("");
    setErrorUsername("");
    setSwitching(username);
    const result = await activateSavedAccount(username);
    // 成功時は画面が切り替わるまで「切り替え中」の表示を残す (一瞬消えて戻るちらつきを避ける)。
    if (!result.ok) {
      setSwitching("");
      // 401（期限切れ）と 403（別端末）でメッセージを出し分ける。
      // 403 はトークンを破棄していないため、パスワードでログインし直せば
      // この端末に再紐付けできる。
      if (result.status === 401 || result.kind === "expired") {
        setError("切り替えトークンの期限が切れました。パスワードでログインしてください");
        setErrorKind("expired");
      } else if (result.status === 403 || result.kind === "other-device") {
        setError("別端末のため切り替えできません。パスワードでログインするとこの端末に紐付けられます");
        setErrorKind("other-device");
      } else {
        setError(result.error || "切り替えに失敗しました");
        setErrorKind("generic");
      }
      setErrorUsername(username);
      setAccounts(readSavedAccounts());
      return;
    }
    try { navigator.vibrate?.(10); } catch { /* 非対応端末は無視 */ }
    window.location.href = "/home";
  };

  const forget = async (username: string) => {
    // 2026-12-06 日次 #13: 削除前に確認する。removeSavedAccount は
    // localStorage の削除に加えサーバー側の切替トークンも revoke するため、
    // 誤タップ1回でワンタップ切り替えが恒久的に消えてしまう。
    if (removing || switching) return;
    if (!window.confirm("保存済みアカウントを削除しますか？次回からパスワード入力が必要になります。")) return;
    // 2026-12-15 連続スイープ 0741 #8: await してから一覧を更新し、
    // 失敗を表示する。従来は未 await で成功しても行が残って見え、
    // 失敗は無言、削除直後のタップで activate と revoke が競合した。
    setRemoving(username);
    setError("");
    setErrorKind("");
    setErrorUsername("");
    try {
      const ok = await removeSavedAccount(username);
      setAccounts(readSavedAccounts());
      if (!ok) {
        setError("端末からの削除に失敗しました。通信状態を確認してからもう一度お試しください");
        setErrorKind("generic");
        setErrorUsername(username);
      }
    } catch {
      setAccounts(readSavedAccounts());
      setError("端末からの削除に失敗しました。通信状態を確認してからもう一度お試しください");
      setErrorKind("generic");
      setErrorUsername(username);
    } finally {
      setRemoving("");
    }
  };

  // ログアウト: 先に保存済みアカウントを削除してからサーバー側の
  // LoginSession 行を消し、Cookie を消す。改良後の removeSavedAccount は
  // サーバー側の切替トークンも revoke する。revoke は認証必須のため、
  // ログアウト API より先に呼ぶ（revoke が 404 の場合はローカル削除のみ）。
  // JWT だけだと盗まれたトークンが 30 日使えてしまうため、行の削除が本体。
  // API が失敗してもログアウトは続ける。
  const logout = async () => {
    setOpen(false);
    // 2026-12-12 連続スイープ 1541 #1: セッションが有効なうちにこの端末の
    // プッシュ購読を切り離す (サーバー行削除 + ローカル解除)。残すと
    // ログアウト後も旧アカウントの DM 本文などが OS 通知で届き続ける。
    const pushEndpoint = await detachPushForLogout().catch(() => null);
    if (currentUsername) await removeSavedAccount(currentUsername).catch(() => {});
    await fetch("/api/auth/logout", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      // サーバー側でも購読行の削除を試みるための二重の手当て。
      body: JSON.stringify(pushEndpoint ? { pushEndpoint } : {}),
    }).catch(() => {});
    signOut({ callbackUrl: "/login" });
  };

  return (
    <div ref={panelRef} className="relative">
      {!inline && <button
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
      </button>}

      {switching && typeof document !== "undefined" && createPortal(
        <div role="status" aria-live="polite" className="fixed inset-0 z-[200] flex flex-col items-center justify-center gap-4 bg-black/60 backdrop-blur-sm animate-fade-up">
          <Avatar
            src={accounts.find((a) => a.username === switching)?.avatarUrl}
            name={accounts.find((a) => a.username === switching)?.displayName || switching}
            size={72}
            className="ring-4 ring-white/25 animate-pulse"
          />
          <div className="text-center text-white">
            <div className="text-lg font-black">@{switching} に切り替え中…</div>
            <div className="mt-1 text-xs text-white/70">少しお待ちください</div>
          </div>
        </div>,
        document.body,
      )}

      {panelOpen && (
        <div className={inline ? "p-1" : "absolute bottom-[calc(100%+8px)] left-0 z-50 w-[300px] max-w-[86vw] card !p-2 shadow-2xl animate-fade-up max-h-[calc(100dvh-6rem)] overflow-y-auto overscroll-contain"}>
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
          {others.map((a) => {
            const tokenStatus = getSwitchTokenStatus(a);
            return (
            <div key={a.username} className="flex items-center gap-2 px-1 py-1">
              <button
                type="button"
                onClick={() => (tokenStatus === "valid" ? switchTo(a.username) : (window.location.href = `/login?add=1&username=${encodeURIComponent(a.username)}`))}
                disabled={switching !== "" || removing !== ""}
                className="flex flex-1 min-w-0 items-center gap-3 px-2 py-2 rounded-xl hover:bg-tertiary transition-colors text-left disabled:opacity-50"
              >
                <Avatar src={a.avatarUrl} name={a.displayName || a.username} size={38} className="shrink-0" />
                <span className="flex-1 min-w-0 text-sm">
                  <span className="block font-bold text-primary truncate">{a.displayName || a.username}</span>
                  <span className="block text-muted text-xs truncate">
                    @{a.username}
                    {tokenStatus === "valid"
                      ? (removing === a.username ? " ・削除中…" : switching === a.username ? " ・切り替え中…" : " ・タップで切り替え")
                      : tokenStatus === "expired"
                        ? " ・期限切れ・タップしてパスワードでログイン"
                        : " ・未発行・タップしてパスワードでログイン"}
                  </span>
                </span>
              </button>
              <button
                type="button"
                onClick={() => void forget(a.username)}
                disabled={removing !== "" || switching !== ""}
                className="text-xs text-muted hover:text-red-400 shrink-0 px-2 py-2 disabled:opacity-50"
                aria-label={`@${a.username} をこの端末から削除`}
                title="この端末から削除"
              >
                {removing === a.username ? "削除中…" : "削除"}
              </button>
            </div>
            );
          })}

          {error && (
            <div className="mx-2 my-1 text-xs p-2 rounded-lg bg-red-500/15 text-red-400">
              <div>{error}</div>
              {(errorKind === "expired" || errorKind === "other-device") && errorUsername && (
                <Link href={`/login?add=1&username=${encodeURIComponent(errorUsername)}`} className="inline-block mt-1 font-bold underline">
                  パスワードでログインする
                </Link>
              )}
            </div>
          )}

          <div className="border-t border-app mt-1 pt-1">
            <Link
              href="/login?add=1"
              onClick={onNavigate}
              className="flex items-center gap-3 px-3 py-2.5 rounded-xl hover:bg-tertiary transition-colors text-sm font-medium"
            >
              <Plus size={18} className="text-muted shrink-0" />
              既存のアカウントを追加
            </Link>
            <Link
              href="/register?add=1"
              onClick={onNavigate}
              className="flex items-center gap-3 px-3 py-2.5 rounded-xl hover:bg-tertiary transition-colors text-sm font-medium"
            >
              <UserPlus size={18} className="text-muted shrink-0" />
              新しいアカウントを作成
            </Link>
            {!inline && (
            <button
              type="button"
              onClick={() => { setOpen(false); window.dispatchEvent(new CustomEvent("app:shortcuts-open")); }}
              className="w-full flex items-center gap-3 px-3 py-2.5 rounded-xl hover:bg-tertiary transition-colors text-sm font-medium"
            >
              <Keyboard size={18} className="text-muted shrink-0" />
              ショートカット一覧
            </button>
            )}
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
