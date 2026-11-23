import { isAllowedPostImageUrl } from "@/lib/imagekitUrl";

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
  // アカウント切替専用の短命なopaque token。NextAuth本体のsession tokenは保存しない。
  switchToken?: string;
};

const STORAGE_KEY = "xcord:saved-accounts";

export function readSavedAccounts(): SavedAccount[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    // 旧バージョンがlocalStorageへ保存した本物のsessionTokenを即時破棄し、
    // アカウント切替用のswitchTokenだけを残す。
    let changed = false;
    const sanitized = parsed.map((item) => {
      if (item && typeof item === "object" && "sessionToken" in item) {
        const { sessionToken: _discarded, ...safe } = item as Record<string, unknown>;
        changed = true;
        return safe;
      }
      return item;
    });
    if (changed) {
      try { window.localStorage.setItem(STORAGE_KEY, JSON.stringify(sanitized.slice(0, 12))); } catch {}
    }
    return sanitized
      .filter((item) => item && typeof item.username === "string")
      .map((item) => ({
        username: String(item.username),
        displayName: typeof item.displayName === "string" ? item.displayName : "",
        bio: typeof item.bio === "string" ? item.bio : "",
        // B1以前に保存された任意ホストのアバター／バナーは描画側で弾く
        // (ログイン画面は認証前・自分の端末のみだが、念のため)。
        // 許可外は空文字にしてイニシャル表示に落とす。
        avatarUrl: typeof item.avatarUrl === "string" && isAllowedPostImageUrl(item.avatarUrl) ? item.avatarUrl : "",
        bannerUrl: typeof item.bannerUrl === "string" && isAllowedPostImageUrl(item.bannerUrl) ? item.bannerUrl : "",
        xHandle: typeof item.xHandle === "string" ? item.xHandle : "",
        instagramHandle: typeof item.instagramHandle === "string" ? item.instagramHandle : "",
        theme: typeof item.theme === "string" ? item.theme : "",
        accentColor: typeof item.accentColor === "string" ? item.accentColor : "",
        uiMode: typeof item.uiMode === "string" ? item.uiMode : "",
        lastUsedAt: typeof item.lastUsedAt === "string" ? item.lastUsedAt : new Date(0).toISOString(),
        switchToken: typeof item.switchToken === "string" ? item.switchToken : "",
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
    switchToken: account.switchToken ?? existing?.switchToken ?? "",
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
      fetch("/api/account-switch/token", { method: "POST", cache: "no-store", headers: { "x-xcord-device-id": ensureDeviceId() } }),
      fetch("/api/me", { cache: "no-store" }),
    ]);
    const tokenData = tokenRes.ok ? await tokenRes.json() : null;
    const me = meRes.ok ? await meRes.json() : null;
    // トークン発行に失敗しても、保存済みの有効なトークンを消してはいけない。
    // 空文字で上書きすると (?? は空文字を上書きとみなすため) ワンタップ切り替えが
    // 永久に壊れる。新しいトークンが取れたときだけ差し替え、取れなかったら
    // 既存のトークンを残す (次回の読み込みで取り直す)。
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
      ...(typeof tokenData?.switchToken === "string" && tokenData.switchToken
        ? { switchToken: tokenData.switchToken }
        : {}),
    });
  } catch {
    saveAccount(account);
  }
}

export async function activateSavedAccount(username: string): Promise<{ ok: boolean; error?: string }> {
  const account = readSavedAccounts().find((a) => a.username === username);
  if (!account?.switchToken) {
    return { ok: false, error: "この端末に保存されたログインがありません。パスワードを入力してください" };
  }
  try {
    const res = await fetch("/api/account-switch/activate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ switchToken: account.switchToken, deviceId: ensureDeviceId() }),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      // 期限切れ (401)・別端末 (403) のときだけ保存トークンを破棄する。
      // 500 や一時的な通信エラーで消してしまうと、ワンタップ切り替えが
      // 永久に壊れてパスワード必須になる (一度消えたトークンは戻らない)。
      if (res.status === 401 || res.status === 403) {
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
          switchToken: "",
        });
      }
      return { ok: false, error: data.error || "切り替えに失敗しました。もう一度お試しください" };
    }
    const data = await res.json().catch(() => ({}));
    saveAccount({ ...account, switchToken: typeof data.switchToken === "string" ? data.switchToken : account.switchToken, lastUsedAt: new Date().toISOString() });
    return { ok: true };
  } catch {
    return { ok: false, error: "通信に失敗しました" };
  }
}


export function ensureDeviceId(): string {
  if (typeof document === "undefined") return "";
  const existing = document.cookie.split(";").map((v) => v.trim()).find((v) => v.startsWith("xcord.device="));
  if (existing) {
    try {
      return decodeURIComponent(existing.slice("xcord.device=".length));
    } catch {
      // 壊れた Cookie は無視して新しい deviceId を発行する
    }
  }
  const id = typeof crypto !== "undefined" && typeof crypto.randomUUID === "function" ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  document.cookie = `xcord.device=${encodeURIComponent(id)}; Path=/; Max-Age=31536000; SameSite=Lax`;
  return id;
}
