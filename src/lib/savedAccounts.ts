export type SavedAccount = {
  username: string;
  displayName?: string | null;
  bio?: string | null;
  avatarUrl?: string | null;
  bannerUrl?: string | null;
  xHandle?: string | null;
  instagramHandle?: string | null;
  theme?: string | null;
  accentColor?: string | null;
  uiMode?: string | null;
  lastUsedAt: string;
  // 旧セッションの署名済みトークン。期限切れならサーバー側で弾く。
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
        bio: typeof item.bio === "string" ? item.bio : "",
        avatarUrl: typeof item.avatarUrl === "string" ? item.avatarUrl : "",
        bannerUrl: typeof item.bannerUrl === "string" ? item.bannerUrl : "",
        xHandle: typeof item.xHandle === "string" ? item.xHandle : "",
        instagramHandle: typeof item.instagramHandle === "string" ? item.instagramHandle : "",
        theme: typeof item.theme === "string" ? item.theme : "",
        accentColor: typeof item.accentColor === "string" ? item.accentColor : "",
        uiMode: typeof item.uiMode === "string" ? item.uiMode : "",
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
    bio: account.bio ?? existing?.bio ?? "",
    avatarUrl: account.avatarUrl ?? existing?.avatarUrl ?? "",
    bannerUrl: account.bannerUrl ?? existing?.bannerUrl ?? "",
    xHandle: account.xHandle ?? existing?.xHandle ?? "",
    instagramHandle: account.instagramHandle ?? existing?.instagramHandle ?? "",
    theme: account.theme ?? existing?.theme ?? "",
    accentColor: account.accentColor ?? existing?.accentColor ?? "",
    uiMode: account.uiMode ?? existing?.uiMode ?? "",
    sessionToken: account.sessionToken ?? existing?.sessionToken ?? "",
    lastUsedAt: account.lastUsedAt || new Date().toISOString(),
  };
  const rest = readSavedAccounts().filter((item) => item.username !== trimmedUsername);
  writeSavedAccounts([nextAccount, ...rest]);
}

export function removeSavedAccount(username: string) {
  writeSavedAccounts(readSavedAccounts().filter((item) => item.username !== username));
}

export async function cacheCurrentSessionToken(account: { username: string; displayName?: string | null; avatarUrl?: string | null }) {
  try {
    const [tokenRes, meRes] = await Promise.all([
      fetch("/api/account-switch/token", { cache: "no-store" }),
      fetch("/api/me", { cache: "no-store" }),
    ]);
    const tokenData = tokenRes.ok ? await tokenRes.json() : null;
    const me = meRes.ok ? await meRes.json() : null;
    saveAccount({
      ...account,
      displayName: me?.displayName ?? account.displayName,
      avatarUrl: me?.avatarUrl ?? account.avatarUrl,
      bio: me?.bio ?? null,
      bannerUrl: me?.bannerUrl ?? null,
      xHandle: me?.xHandle ?? null,
      instagramHandle: me?.instagramHandle ?? null,
      theme: me?.theme ?? null,
      accentColor: me?.accentColor ?? null,
      uiMode: me?.uiMode ?? null,
      sessionToken: tokenData?.token || "",
    });
  } catch {
    saveAccount(account);
  }
}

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
      saveAccount({
        username: account.username,
        displayName: account.displayName,
        bio: account.bio,
        avatarUrl: account.avatarUrl,
        bannerUrl: account.bannerUrl,
        xHandle: account.xHandle,
        instagramHandle: account.instagramHandle,
        theme: account.theme,
        accentColor: account.accentColor,
        uiMode: account.uiMode,
        sessionToken: "",
      });
      return { ok: false, error: data.error || "切り替えに失敗しました。パスワードを入力してください" };
    }
    saveAccount({ ...account, lastUsedAt: new Date().toISOString() });
    return { ok: true };
  } catch {
    return { ok: false, error: "通信に失敗しました" };
  }
}


export function ensureDeviceId(): string {
  if (typeof document === "undefined") return "";
  const existing = document.cookie.split(";").map((v) => v.trim()).find((v) => v.startsWith("xcord.device="));
  if (existing) return decodeURIComponent(existing.slice("xcord.device=".length));
  const id = typeof crypto !== "undefined" && typeof crypto.randomUUID === "function" ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  document.cookie = `xcord.device=${encodeURIComponent(id)}; Path=/; Max-Age=31536000; SameSite=Lax`;
  return id;
}
