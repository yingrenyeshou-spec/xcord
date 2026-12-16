"use client";
import { useEffect, useState } from "react";
import { signIn } from "next-auth/react";
import Link from "next/link";
import { Eye, EyeOff } from "lucide-react";
import { removeSavedAccount, SavedAccount, readSavedAccounts, cacheCurrentSessionToken, activateSavedAccount, ensureDeviceId, getSwitchTokenStatus } from "@/lib/savedAccounts";
import { transferPushToCurrentUser } from "@/lib/pushClient";
import {isAllowedPostImageUrl, optimizedAvatarUrl} from "@/lib/imagekitUrl";
import { LogoMark } from "@/components/Logo";

// middleware が付けた ?callbackUrl=<元のパス> があれば、ログイン後にそこへ戻る。
// 相対パス ("/" 始まり・"//" でない) だけを許可し、外部 URL への
// リダイレクト (オープンリダイレクト) には使えないようにする。
function getSafeCallbackUrl(): string {
  if (typeof window === "undefined") return "/home";
  const raw = new URLSearchParams(window.location.search).get("callbackUrl") || "";
  // 2026-12-16 連続スイープ 0941 #2: "/\\evil.example" やタブ混入は
  // URL 解釈で外部サイトになるため、バックスラッシュ・制御文字を弾き、
  // 自オリジンへ解決されることまで確認する。
  if (!raw.startsWith("/") || raw.startsWith("//")) return "/home";
  if (/[\\\u0000-\u001f\u007f]/.test(raw)) return "/home";
  try {
    const resolved = new URL(raw, window.location.origin);
    if (resolved.origin !== window.location.origin) return "/home";
    return resolved.pathname + resolved.search + resolved.hash;
  } catch {
    return "/home";
  }
}

export default function LoginForm({ isAddMode = false }: { isAddMode?: boolean }) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [switchingUsername, setSwitchingUsername] = useState("");
  // 2026-12-15 連続スイープ 0741 #8: 端末削除中の行を無効化する。
  const [removingUsername, setRemovingUsername] = useState("");
  const [savedAccounts, setSavedAccounts] = useState<SavedAccount[]>([]);
  const [recoveryCandidate, setRecoveryCandidate] = useState<{ username: string; image?: string | null } | null>(null);

  useEffect(() => {
    setSavedAccounts(readSavedAccounts());
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const preset = new URLSearchParams(window.location.search).get("username");
    if (preset) setUsername(preset);

    // DBが消えていても、署名済みのXCORDセッションCookieが残っていれば
    // 「復旧可能なアカウント」として検出する。パスワード自体は取得しない。
    fetch("/api/account-recovery/status", { cache: "no-store" })
      .then((r) => r.ok ? r.json() : null)
      .then((data) => {
        if (data?.recoverable && data.user?.username) {
          setRecoveryCandidate(data.user);
          setUsername((current) => current || data.user.username);
        }
      })
      .catch(() => {});
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    // 2026-12-13 日次 #低c: 送信中の二重送信 (Enter 連打等) を防ぐ。
    if (loading) return;
    setError("");
    setLoading(true);
    try {
      ensureDeviceId();
      const res = await signIn("credentials", {
        username: username.trim(),
        password,
        redirect: false,
      });
      if (res?.error) {
        setLoading(false);
        // 2026-11-29 日次 #2: レート制限時は専用メッセージを出す
        // (auth.ts が RATE_LIMITED を投げる)。
        if (res.error === "RATE_LIMITED") {
          setError("試行回数が多すぎます。しばらくしてからお試しください");
        } else {
          setError("ユーザー名またはパスワードが違います");
        }
        return;
      }
      // 次回からパスワード無しで切り替えられるよう、今のセッションをこの端末にキャッシュしておく
      // 2026-11-29 日次 #7: 遅い回線で発行が詰まっても遷移を遅らせないよう、
      // 5 秒で切り上げて先に遷移する (発行はバックグラウンドで続く。
      // 失敗しても次回以降の読み込みで取り直す)。
      const cachePromise = cacheCurrentSessionToken({ username: username.trim() });
      cachePromise.catch(() => {});
      // 2026-12-13 日次 #2: 通常のパスワードログインでも、この端末の
      // プッシュ購読をログインしたユーザーへ付け替える (切替経路だけに
      // あったため、旧アカウントの DM 本文が届き続けていた)。
      // 失敗してもログインは止めない。全リロード (#16) で中断されない
      // よう、キャッシュ発行と同じ 5 秒枠の中で待つ。
      const transferPromise = transferPushToCurrentUser().catch(() => false);
      await Promise.race([
        Promise.all([cachePromise, transferPromise]),
        new Promise((r) => setTimeout(r, 5000)),
      ]);
      setLoading(false);
      // 2026-11-29 日次 #3: 深いリンクから来たときは元の行き先へ戻る。
      // 2026-12-13 日次 #16: アカウント追加時のパスワードログインでも
      // 前アカウントの SWR キャッシュが残らないよう、ワンタップ切替と
      // 同じ全リロードで遷移する (router.push だと旧データが見える)。
      window.location.href = getSafeCallbackUrl();
    } catch {
      // 2026-11-29 日次 #4: 通信失敗時にボタンが「ログイン中...」のまま
      // 固まらないよう、try/catch で囲んで loading を戻す。
      setLoading(false);
      setError("通信に失敗しました。もう一度お試しください");
    }
  };

  const quickSwitch = async (accountUsername: string) => {
    // 2026-12-13 日次 #低c: 切替中の二重タップで activate を二重に
    // 走らせない (トークンのローテーション競合を防ぐ)。
    // #8: 削除中の行へのタップも activate×revoke 競合になるため弾く。
    if (switchingUsername || removingUsername) return;
    setError("");
    setSwitchingUsername(accountUsername);
    const result = await activateSavedAccount(accountUsername);
    setSwitchingUsername("");
    if (!result.ok) {
      // 401（期限切れ）と 403（別端末）でメッセージを出し分ける。
      // 403 はトークンを破棄していないため、パスワードでログインし直せば
      // この端末に再紐付けできる（その後はワンタップ切り替えに戻る）。
      if (result.status === 403 || result.kind === "other-device") {
        setError("別端末のため切り替えできません。パスワードでログインするとこの端末に紐付けられます");
      } else if (result.status === 401 || result.kind === "expired") {
        setError("切り替えトークンの期限が切れました。パスワードを入力してください");
      } else {
        setError(result.error || "切り替えに失敗しました。パスワードを入力してください");
      }
      setUsername(accountUsername);
      setSavedAccounts(readSavedAccounts());
      return;
    }
    window.location.href = "/home";
  };

  const forgetAccount = async (accountUsername: string) => {
    // 2026-12-06 日次 #13: 削除前に確認する。removeSavedAccount は
    // localStorage の削除に加えサーバー側の切替トークンも revoke するため、
    // 誤タップ1回でワンタップ切り替えが恒久的に消えてしまう。
    if (removingUsername || switchingUsername) return;
    if (!window.confirm("保存済みアカウントを削除しますか？次回からパスワード入力が必要になります。")) return;
    // 2026-12-15 連続スイープ 0741 #8: await してから一覧を更新し、
    // 失敗を表示する。従来は未 await で成功しても行が残って見え、
    // 失敗は無言、削除直後のタップで activate と revoke が競合した。
    setRemovingUsername(accountUsername);
    setError("");
    try {
      const ok = await removeSavedAccount(accountUsername);
      setSavedAccounts(readSavedAccounts());
      if (ok) {
        if (username === accountUsername) setUsername("");
      } else {
        setError("端末からの削除に失敗しました。通信状態を確認してからもう一度お試しください");
      }
    } catch {
      setSavedAccounts(readSavedAccounts());
      setError("端末からの削除に失敗しました。通信状態を確認してからもう一度お試しください");
    } finally {
      setRemovingUsername("");
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-primary p-4 relative overflow-hidden">
      <div className="w-full max-w-[400px] space-y-4">
        <div className="text-center mb-8">
          <div className="mb-5 flex justify-center">
            <LogoMark size={72} rounded="rounded-[20px]" />
          </div>
          <h1 className="text-[28px] font-black text-primary tracking-tight">Xcord へようこそ</h1>
          <p className="text-muted text-sm mt-2">
            {isAddMode ? "別のアカウントでログインします。今のアカウントは保存されたまま残ります。" : "アカウントにログインしてください"}
          </p>
          {isAddMode && (
            <p className="text-sm mt-3">
              <Link href="/home" className="accent hover:underline">← キャンセルしてホームに戻る</Link>
            </p>
          )}
        </div>

        {recoveryCandidate && (
          <div className="card border-amber-400/30 bg-amber-400/10 space-y-3">
            <div>
              <h2 className="text-sm font-semibold">以前のアカウントを検出しました</h2>
              <p className="text-xs text-muted mt-1">このブラウザに残っている安全なログイン情報から、@{recoveryCandidate.username} を復旧できます。</p>
            </div>
            <Link href="/recover" className="btn w-full">アカウントを復旧する</Link>
          </div>
        )}

        {savedAccounts.length > 0 && (
          <div className="card space-y-3">
            <div>
              <h2 className="text-sm font-semibold">この端末のアカウント</h2>
              <p className="text-xs text-muted mt-1">ログイン済みのアカウントはワンタップで切り替えられます。</p>
            </div>
            <div className="space-y-2">
              {savedAccounts.map((account) => {
                const isSwitching = switchingUsername === account.username;
                const tokenStatus = getSwitchTokenStatus(account);
                return (
                  <div key={account.username} className="flex items-center gap-3 rounded-2xl bg-tertiary/40 p-3 border border-app shadow-[0_14px_36px_rgba(0,0,0,.18)]">
                    <button
                      type="button"
                      onClick={() => (tokenStatus === "valid" ? quickSwitch(account.username) : setUsername(account.username))}
                      disabled={switchingUsername !== "" || removingUsername !== ""}
                      className="flex min-w-0 flex-1 items-center gap-3 text-left"
                    >
                      <div className="w-10 h-10 rounded-full accent-bg overflow-hidden flex items-center justify-center text-white font-bold shrink-0">
                        {/* B1以前の任意ホストアバターは描画せずイニシャルに落とす。 */}
                        {account.avatarUrl && isAllowedPostImageUrl(account.avatarUrl) ? <img src={optimizedAvatarUrl(account.avatarUrl, 96)} alt="" className="w-full h-full object-cover" /> : account.displayName?.[0] || account.username[0]?.toUpperCase()}
                      </div>
                      <div className="min-w-0">
                        <div className="font-medium truncate">{account.displayName || account.username}</div>
                        <div className="text-xs text-muted truncate">
                          @{account.username}
                          {tokenStatus === "valid" ? (
                            <span className="ml-1.5 accent">・{removingUsername === account.username ? "削除中…" : isSwitching ? "切り替え中…" : "タップでログイン"}</span>
                          ) : tokenStatus === "expired" ? (
                            <span className="ml-1.5">・期限切れ：パスワードが必要</span>
                          ) : (
                            <span className="ml-1.5">・パスワードが必要</span>
                          )}
                        </div>
                      </div>
                    </button>
                    <button type="button" onClick={() => void forgetAccount(account.username)} disabled={removingUsername !== "" || switchingUsername !== ""} className="text-xs text-muted hover:text-red-400 shrink-0 disabled:opacity-50">
                      {removingUsername === account.username ? "削除中…" : "削除"}
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        <form onSubmit={handleSubmit} className="card glass-panel space-y-4">
          <h2 className="text-xl font-semibold">ログイン</h2>
          {error && <div className="text-sm p-2 rounded bg-red-500/20 text-red-400">{error}</div>}
          <div>
            <label className="block text-sm text-muted mb-1">ユーザー名</label>
            <input className="input" value={username} onChange={(e) => setUsername(e.target.value)} required autoFocus />
          </div>
          <div>
            <label className="block text-sm text-muted mb-1">パスワード</label>
            <div className="relative">
              <input
                type={showPassword ? "text" : "password"}
                className="input pr-10"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
                autoComplete="current-password"
              />
              <button
                type="button"
                onClick={() => setShowPassword((v) => !v)}
                aria-label={showPassword ? "パスワードを隠す" : "パスワードを表示"}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-muted hover:text-primary p-1"
              >
                {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
              </button>
            </div>
          </div>
          <button type="submit" disabled={loading} className="btn w-full">
            {loading ? "ログイン中..." : "ログイン"}
          </button>
          <div className="text-center text-sm text-muted space-y-2 pt-2">
            <div>
              アカウントをお持ちでない? <Link href="/register" className="accent hover:underline">新規登録</Link>
            </div>
            <div>
              パスワードを忘れた? <Link href="/support" className="accent hover:underline">パスワード復旧</Link>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
