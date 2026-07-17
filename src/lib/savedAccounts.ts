export type SavedAccount = {
  username: string;
  displayName?: string | null;
  avatarUrl?: string | null;
  lastUsedAt: string;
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
  const nextAccount: SavedAccount = {
    username: account.username.trim(),
    displayName: account.displayName || "",
    avatarUrl: account.avatarUrl || "",
    lastUsedAt: account.lastUsedAt || new Date().toISOString(),
  };
  if (!nextAccount.username) return;
  const rest = readSavedAccounts().filter((item) => item.username !== nextAccount.username);
  writeSavedAccounts([nextAccount, ...rest]);
}

export function removeSavedAccount(username: string) {
  writeSavedAccounts(readSavedAccounts().filter((item) => item.username !== username));
}
