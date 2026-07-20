"use client";
import { useEffect, useState } from "react";
import { signIn } from "next-auth/react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { removeSavedAccount, SavedAccount, readSavedAccounts } from "@/lib/savedAccounts";

export default function LoginPage() {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [savedAccounts, setSavedAccounts] = useState<SavedAccount[]>([]);
  const router = useRouter();

  useEffect(() => {
    setSavedAccounts(readSavedAccounts());
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const preset = new URLSearchParams(window.location.search).get("username");
    if (preset) setUsername(preset);
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setLoading(true);
    const res = await signIn("credentials", {
      username: username.trim(),
      password,
      redirect: false,
    });
    setLoading(false);
    if (res?.error) setError("ユーザー名またはパスワードが違います");
    else router.push("/home");
  };

  const forgetAccount = (accountUsername: string) => {
    removeSavedAccount(accountUsername);
    setSavedAccounts(readSavedAccounts());
    if (username === accountUsername) setUsername("");
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-primary p-4">
      <div className="w-full max-w-md space-y-4">
        <div className="text-center mb-8">
          <div className="inline-flex items-center justify-center w-16 h-16 rounded-2xl accent-bg mb-4">
            <svg width="32" height="32" viewBox="0 0 24 24" fill="white">
              <path d="M12 2L2 7l10 5 10-5-10-5zm0 12l-10-5v10l10 5 10-5V9l-10 5z" />
            </svg>
          </div>
          <h1 className="text-3xl font-bold text-primary">XCord</h1>
          <p className="text-muted mt-2">Discordに近い空気感で、会話もサーバー運営もすぐ始められる</p>
        </div>

        {savedAccounts.length > 0 && (
          <div className="card space-y-3">
            <div>
              <h2 className="text-sm font-semibold">この端末のアカウント</h2>
              <p className="text-xs text-muted mt-1">クリックでユーザー名を入力欄に反映できます。</p>
            </div>
            <div className="space-y-2">
              {savedAccounts.map((account) => (
                <div key={account.username} className="flex items-center gap-3 rounded-2xl bg-tertiary/40 p-3">
                  <button type="button" onClick={() => setUsername(account.username)} className="flex min-w-0 flex-1 items-center gap-3 text-left">
                    <div className="w-10 h-10 rounded-full accent-bg overflow-hidden flex items-center justify-center text-white font-bold shrink-0">
                      {account.avatarUrl ? <img src={account.avatarUrl} alt="" className="w-full h-full object-cover" /> : account.displayName?.[0] || account.username[0]?.toUpperCase()}
                    </div>
                    <div className="min-w-0">
                      <div className="font-medium truncate">{account.displayName || account.username}</div>
                      <div className="text-xs text-muted truncate">@{account.username}</div>
                    </div>
                  </button>
                  <button type="button" onClick={() => forgetAccount(account.username)} className="text-xs text-muted hover:text-red-400 shrink-0">
                    削除
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        <form onSubmit={handleSubmit} className="card space-y-4">
          <h2 className="text-xl font-semibold">ログイン</h2>
          {error && <div className="text-sm p-2 rounded bg-red-500/20 text-red-400">{error}</div>}
          <div>
            <label className="block text-sm text-muted mb-1">ユーザー名</label>
            <input className="input" value={username} onChange={(e) => setUsername(e.target.value)} required autoFocus />
          </div>
          <div>
            <label className="block text-sm text-muted mb-1">パスワード</label>
            <input type="password" className="input" value={password} onChange={(e) => setPassword(e.target.value)} required />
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
