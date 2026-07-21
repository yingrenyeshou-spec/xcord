export type SavedAccount = {
  username: string;
  displayName?: string | null;
  avatarUrl?: string | null;
  lastUsedAt: string;
  // 前回ログイン時のセッションを暗号化したトークン。これがあれば
  // パスワード無しで即座にこのアカウントへ切り替えられる。期限切れなら
  // activate API側で弾かれ、通常のパスワードログインにフォールバックする。
  sessionToken?: string;
};

const STORAGE_KEY = "xcord:saved-accounts";

export function readSavedAccounts(): SavedAccount[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item) => item && typeof item.username === "string")
      .map((item) => ({
        username: String(item.username),
        displayName: typeof item.displayName === "string" ? item.displayName : "",
        avatarUrl: typeof item.avatarUrl === "string" ? item.avatarUrl : "",
        lastUsedAt: typeof item.lastUsedAt === "string" ? item.lastUsedAt : new Date(0).toISOString(),
        sessionToken: typeof item.sessionToken === "string" ? item.sessionToken : "",
      }))
      .sort((a, b) => +new Date(b.lastUsedAt) - +new Date(a.lastUsedAt));
  } catch {
    return [];
  }
}

export function writeSavedAccounts(accounts: SavedAccount[]) {
  if (typeof window === "undefined") return;
  window.localStorage.setItem(STORAGE_KEY, JSON.stringify(accounts.slice(0, 12)));
}

export function saveAccount(account: Omit<SavedAccount, "lastUsedAt"> & { lastUsedAt?: string }) {
  const trimmedUsername = account.username.trim();
  if (!trimmedUsername) return;
  const existing = readSavedAccounts().find((item) => item.username === trimmedUsername);
  const nextAccount: SavedAccount = {
    username: trimmedUsername,
    displayName: account.displayName ?? existing?.displayName ?? "",
    avatarUrl: account.avatarUrl ?? existing?.avatarUrl ?? "",
    // sessionToken を渡さない呼び出し(表示名の更新など)では、既存のキャッシュ済みトークンを保持する
    sessionToken: account.sessionToken ?? existing?.sessionToken ?? "",
    lastUsedAt: account.lastUsedAt || new Date().toISOString(),
  };
  const rest = readSavedAccounts().filter((item) => item.username !== trimmedUsername);
  writeSavedAccounts([nextAccount, ...rest]);
}

export function removeSavedAccount(username: string) {
  writeSavedAccounts(readSavedAccounts().filter((item) => item.username !== username));
}

// ログイン成功直後に呼ぶ: 今のセッションを暗号化トークンごとキャッシュし、
// 次回からはパスワード無しでこのアカウントに切り替えられるようにする。
export async function cacheCurrentSessionToken(account: { username: string; displayName?: string | null; avatarUrl?: string | null }) {
  try {
    const res = await fetch("/api/account-switch/token");
    if (!res.ok) {
      // トークン取得に失敗しても、表示名などは保存しておく(パスワード入力へのフォールバックは維持)
      saveAccount(account);
      return;
    }
    const data = await res.json();
    saveAccount({ ...account, sessionToken: data.token || "" });
  } catch {
    saveAccount(account);
  }
}

// 保存済みアカウントのキャッシュ済みトークンで、パスワード無しに即座に切り替える。
export async function activateSavedAccount(username: string): Promise<{ ok: boolean; error?: string }> {
  const account = readSavedAccounts().find((a) => a.username === username);
  if (!account?.sessionToken) {
    return { ok: false, error: "この端末に保存されたログインがありません。パスワードを入力してください" };
  }
  try {
    const res = await fetch("/api/account-switch/activate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: account.sessionToken }),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      // 期限切れトークンはこの端末から消しておく(次回から素直にパスワード入力へ)
      saveAccount({ username: account.username, displayName: account.displayName, avatarUrl: account.avatarUrl, sessionToken: "" });
      return { ok: false, error: data.error || "切り替えに失敗しました。パスワードを入力してください" };
    }
    saveAccount({ username: account.username, displayName: account.displayName, avatarUrl: account.avatarUrl, sessionToken: account.sessionToken, lastUsedAt: new Date().toISOString() });
    return { ok: true };
  } catch {
    return { ok: false, error: "通信に失敗しました" };
  }
}
