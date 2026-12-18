import { signIn } from "next-auth/react";
import { transferPushToCurrentUser } from "@/lib/pushClient";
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
  // 切替トークンの状態。期限情報はサーバーしか持たないため、クライアントは
  // 「トークン有り＝有効」「401で破棄済み＝期限切れ」「発行に失敗したまま＝未発行」
  // をこのフラグで区別する。401でトークンを消した後も expired が残るので、
  // UIは「期限切れ」と「未発行」を出し分けられる。
  switchTokenStatus?: SwitchTokenStatus;
};

// 切替トークンの状態（設計書 §2.4 savedAccounts.ts (3)(4)）。
// valid: switchToken あり（期限はサーバー判定のため「有効とみなす」扱い）。
// expired: activate が 401 を返し、トークンを破棄済み（パスワード入力が必要）。
// missing: トークンが一度も発行されていない／発行に失敗したまま（再発行を試みる）。
export type SwitchTokenStatus = "valid" | "expired" | "missing";

export function getSwitchTokenStatus(account: SavedAccount): SwitchTokenStatus {
  // 401で破棄済み（トークン文字列は空）と、ローテーション保存に失敗して
  // 旧トークンが死んだままの場合は expired を優先する。
  if (account.switchTokenStatus === "expired") return "expired";
  if (account.switchToken) return "valid";
  return "missing";
}

export function switchTokenStatusLabel(status: SwitchTokenStatus): string {
  return status === "valid" ? "有効" : status === "expired" ? "期限切れ" : "未発行";
}

const STORAGE_KEY = "xcord:saved-accounts";

// 2026-12-13 日次 #17: ユーザー名はサーバー側で小文字化されて保存
// されるため、端末側も小文字に統一する。大文字で入力すると別行が
// でき、切替トークンが片方に取り残されて死んでいた。
function normalizeUsername(username: string): string {
  return username.trim().toLowerCase();
}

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
    const rows = sanitized
      .filter((item) => item && typeof item.username === "string")
      .map((item) => ({
        // 2026-12-13 日次 #17: 読み込み時に小文字化し、既存の大文字
        // 行も下の統合で 1 行にまとめる。
        username: normalizeUsername(String(item.username)),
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
        switchTokenStatus:
          item.switchTokenStatus === "valid" || item.switchTokenStatus === "expired" || item.switchTokenStatus === "missing"
            ? item.switchTokenStatus
            : undefined,
      }))
      .sort((a, b) => +new Date(b.lastUsedAt) - +new Date(a.lastUsedAt));
    // 2026-12-13 日次 #17: 大文字/小文字で二重化した既存行を統合する。
    // 最新行を本体とし、空の項目と切替トークンは古い行から補う
    // (トークンが古い行にだけ残っている場合に捨てないため)。
    const byUsername = new Map<string, SavedAccount>();
    for (const row of rows) {
      if (!row.username) continue;
      const kept = byUsername.get(row.username);
      if (!kept) {
        byUsername.set(row.username, row);
        continue;
      }
      if (!kept.switchToken && row.switchToken) {
        kept.switchToken = row.switchToken;
        kept.switchTokenStatus = row.switchTokenStatus;
      }
      for (const field of ["displayName", "bio", "avatarUrl", "bannerUrl", "xHandle", "instagramHandle", "theme", "accentColor", "uiMode"] as const) {
        if (!kept[field] && row[field]) kept[field] = row[field];
      }
    }
    return [...byUsername.values()];
  } catch {
    return [];
  }
}

export function writeSavedAccounts(accounts: SavedAccount[]): boolean {
  // 2026-11-29 連続スイープ 1541 #7: 容量超過／プライベートモードで
  // setItem が throw しても呼び出し元を壊さないよう、成否を boolean で返す。
  if (typeof window === "undefined") return false;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(accounts.slice(0, 12)));
    return true;
  } catch {
    return false;
  }
}

export function saveAccount(
  account: Omit<SavedAccount, "lastUsedAt"> & { lastUsedAt?: string },
  opts?: { updateLastUsedAt?: boolean },
): boolean {
  const trimmedUsername = normalizeUsername(account.username);
  if (!trimmedUsername) return false;
  const existing = readSavedAccounts().find((item) => item.username === trimmedUsername);
  const nextToken = account.switchToken ?? existing?.switchToken ?? "";
  // 2026-12-13 連続スイープ 1541 #42: 明示的な null は「削除済み」
  // として空で上書きする。従来は未指定（undefined）と同じ扱いで
  // 旧アバター・bio が残り続けた。未指定の項目だけ旧値を保持する。
  const pickField = (value: string | null | undefined, prev: string | null | undefined) =>
    value === undefined ? prev ?? "" : value ?? "";
  const nextAccount: SavedAccount = {
    username: trimmedUsername,
    displayName: pickField(account.displayName, existing?.displayName),
    bio: pickField(account.bio, existing?.bio),
    avatarUrl: pickField(account.avatarUrl, existing?.avatarUrl),
    bannerUrl: pickField(account.bannerUrl, existing?.bannerUrl),
    xHandle: pickField(account.xHandle, existing?.xHandle),
    instagramHandle: pickField(account.instagramHandle, existing?.instagramHandle),
    theme: pickField(account.theme, existing?.theme),
    accentColor: pickField(account.accentColor, existing?.accentColor),
    uiMode: pickField(account.uiMode, existing?.uiMode),
    switchToken: nextToken,
    switchTokenStatus:
      account.switchTokenStatus ?? existing?.switchTokenStatus ?? (nextToken ? "valid" : "missing"),
    // 2026-11-29 連続スイープ 1541 #21: updateLastUsedAt:false のときは
    // 既存の lastUsedAt を維持する（me effect の refetch で並び順が変わらない）。
    // 新規行のときだけ現在時刻を入れる。既定は従来どおり現在時刻で更新する。
    lastUsedAt:
      account.lastUsedAt ||
      (opts?.updateLastUsedAt === false
        ? (existing?.lastUsedAt ?? new Date().toISOString())
        : new Date().toISOString()),
  };
  const rest = readSavedAccounts().filter((item) => item.username !== trimmedUsername);
  return writeSavedAccounts([nextAccount, ...rest]);
}

// 2026-11-26 日次 #16: ユーザー名変更時に旧名の保存済みアカウント行を
// 新名へ移行する（切替トークン・表示名等はそのまま引き継ぐ）。新名の行が
// 既にある場合は旧名行だけを消す。移行しないと旧名の死んだ行が残り続け、
// タップしても切替に失敗するだけになる。
export function renameSavedAccount(oldUsername: string, newUsername: string): void {
  const oldName = normalizeUsername(oldUsername);
  const newName = normalizeUsername(newUsername);
  if (!oldName || !newName || oldName === newName) return;
  if (typeof window === "undefined") return;
  const accounts = readSavedAccounts();
  const oldRow = accounts.find((a) => a.username === oldName);
  if (!oldRow) return;
  const existingNew = accounts.find((a) => a.username === newName);
  if (existingNew) {
    // 新名の行が既にある場合は旧名行だけ消し、新名行はそのまま残す
    // （既存行の切替トークンを旧行で上書きしないため）。
    writeSavedAccounts(accounts.filter((a) => a.username !== oldName));
    return;
  }
  writeSavedAccounts([
    { ...oldRow, username: newName, lastUsedAt: new Date().toISOString() },
    ...accounts.filter((a) => a.username !== oldName),
  ]);
}

// 「端末から削除」: localStorage の削除に加え、サーバー側の切替トークンも
// POST /api/account-switch/revoke で無効化する（設計書 §2.4）。
// 2026-12-14 連続スイープ 2341 #7: revoke の成功確認後にローカル行を
// 消す。失敗時は行を残して false を返し、再試行できるようにする。
export async function removeSavedAccount(username: string): Promise<boolean> {
  const trimmed = normalizeUsername(username);
  if (!trimmed) return false;
  // 2026-12-12 連続スイープ 2341 #15: ローカル削除前に切替トークンを
  // 控え、revoke へ提示する。現在ログイン中でないアカウントでも
  // サーバー側トークンを失効できる (従来は本人のセッションでないと
  // 403 になり、14日有効なトークンが残った)。
  const switchToken = readSavedAccounts().find((item) => item.username === trimmed)?.switchToken || "";
  // 2026-12-14 連続スイープ 2341 #7: サーバー側の失効成功を確認して
  // からローカル行を消す。従来は成否に関わらず先にローカル削除して
  // いたため、revoke 失敗時に再試行手段ごと失い、トークンが14日
  // 残った。失敗時は行を残して false を返し、再タップで再試行できる。
  // 例外: ローカルにトークンが無く、セッション経路でも失効できない
  // (401/403 = ログアウト中・別アカウントでログイン中) 場合は、
  // この行が持つ秘密は無いためローカル削除を許す。500・429・通信
  // 失敗は区別して行を残す。
  let revoked = false;
  try {
    const res = await fetch("/api/account-switch/revoke", {
      method: "POST",
      cache: "no-store",
      headers: {
        "Content-Type": "application/json",
        "x-xcord-device-id": ensureDeviceId(),
      },
      body: JSON.stringify(switchToken ? { username: trimmed, switchToken } : { username: trimmed }),
    });
    const data = await res.json().catch(() => null);
    if (res.ok && data?.ok === true) {
      revoked = true;
    } else if (!switchToken && (res.status === 401 || res.status === 403)) {
      revoked = true;
    }
  } catch {
    revoked = false;
  }
  if (!revoked) return false;
  // 2026-11-29 連続スイープ 1541 #7: ローカル書き込みの成否を返す。
  // 呼び出し元が削除の成否（行の残留）を検出できるようにする。
  return writeSavedAccounts(readSavedAccounts().filter((item) => item.username !== trimmed));
}

export async function cacheCurrentSessionToken(
  account: { username: string; displayName?: string | null; avatarUrl?: string | null },
  opts?: { discardExistingToken?: boolean },
): Promise<{ issued: boolean }> {
  const trimmed = normalizeUsername(account.username);
  const existing = readSavedAccounts().find((a) => a.username === trimmed);
  // 2026-12-15 連続スイープ 0741 #5: パスワード変更・復旧後は
  // サーバー側で既存トークンが全削除済みのため、発行失敗時に旧
  // トークンを「valid」として残してはいけない。discardExistingToken
  // 時は旧トークンを破棄し missing にして再発行対象にする。
  const discardExistingToken = opts?.discardExistingToken === true;
  const hadToken = !discardExistingToken && Boolean(existing?.switchToken);
  try {
    // me を先に確認し、別アカウントのセッションなら発行自体を
    // しない (発行は同一端末の既存トークンを置き換えてしまうため)。
    const meRes = await fetch("/api/me", { cache: "no-store" });
    const me = meRes.ok ? await meRes.json().catch(() => null) : null;
    const meUsernameEarly = typeof me?.username === "string" ? normalizeUsername(me.username) : "";
    // 2026-12-14 連続スイープ 2341 #8: /api/me の取得失敗・username
    // 不一致では発行しない (フェイルクローズ)。従来は取得失敗時に
    // フェイルオープンで発行し、別アカウントのセッションだと同一
    // userId+deviceId の既存トークンを全削除して保存済み行を壊した。
    const tokenRes =
      meUsernameEarly === trimmed
        ? await fetch("/api/account-switch/token", { method: "POST", cache: "no-store", headers: { "x-xcord-device-id": ensureDeviceId() } })
        : null;
    const tokenData = tokenRes?.ok ? await tokenRes.json() : null;
    // 2026-12-13 連続スイープ 2341 #3: 発行応答・me の username が
    // 保存先と一致するときだけトークン／プロフィール項目を取り込む。
    // 従来は別アカウントのセッションで発行されたトークンを指定名で
    // 保存し得た (タップすると別人へ切り替わる)。me 取得失敗時は
    // プロフィール項目を null で上書きせず既存値を残す。
    const tokenUsername =
      typeof tokenData?.username === "string" ? normalizeUsername(tokenData.username) : "";
    const meUsername = typeof me?.username === "string" ? normalizeUsername(me.username) : "";
    // #8: 発行応答・me の username が保存先と完全一致するときだけ
    // 取り込む (空文字を一致扱いにしない)。
    const tokenMatches = tokenUsername === trimmed;
    const meMatches = meUsername === trimmed;
    const issued =
      tokenMatches && meMatches && typeof tokenData?.switchToken === "string" && Boolean(tokenData.switchToken);
    const meFields =
      me && meMatches
        ? {
            displayName: me.displayName ?? account.displayName,
            avatarUrl: me.avatarUrl ?? account.avatarUrl,
            bio: me.bio ?? null,
            bannerUrl: me.bannerUrl ?? null,
            xHandle: me.xHandle ?? null,
            instagramHandle: me.instagramHandle ?? null,
            theme: me.theme ?? null,
            accentColor: me.accentColor ?? null,
            uiMode: me.uiMode ?? null,
          }
        : {};
    // トークン発行に失敗しても、保存済みの有効なトークンを消してはいけない。
    // 空文字で上書きすると (?? は空文字を上書きとみなすため) ワンタップ切り替えが
    // 永久に壊れる。新しいトークンが取れたときだけ差し替え、取れなかったら
    // 既存のトークンを残す (次回の読み込みで取り直す)。
    // 発行に失敗し、既存トークンも無い場合は状態を missing として明示的に
    // 保持し、次回以降 ensureSwitchToken() が再発行を試みられるようにする。
    saveAccount({
      ...account,
      ...meFields,
      ...(issued
        ? { switchToken: tokenData.switchToken, switchTokenStatus: "valid" as const }
        : discardExistingToken
          ? { switchToken: "", switchTokenStatus: "missing" as const }
          : { switchTokenStatus: hadToken ? ("valid" as const) : ("missing" as const) }),
    });
    return { issued };
  } catch {
    // 通信エラーでも既存トークンは残し、未発行なら missing を明示する。
    // ただし失効済みトークン (#5) は残さず破棄して missing にする。
    saveAccount({
      ...account,
      ...(discardExistingToken ? { switchToken: "" } : {}),
      switchTokenStatus: hadToken ? "valid" : "missing",
    });
    return { issued: false };
  }
}

// ログイン中のアカウントについて、切替トークンが未発行（missing）の場合に
// 再発行を試みるフック。トークンがある場合は何もしない（再発行による
// 他端末トークンの無効化を避けるため、毎回の再発行はしない）。
// 呼び出し箇所: 設定画面の表示時（me 取得時）、AccountSwitcher を開いた時。
// SidebarNav は本タスクの対象外ファイルのため未配線（親班で1行差し替え可）。
// token ルートはユーザー単位 10回/分のため、同一ユーザーへの再試行は
// 30秒のクールダウン＋並行呼び出しの共有で抑える。
const ensureInFlight = new Map<string, Promise<boolean>>();
const ensureLastAttemptAt = new Map<string, number>();
const ENSURE_COOLDOWN_MS = 30_000;

export type EnsureSwitchTokenResult = { ok: boolean; cooldown: boolean; retryAfterMs?: number };

// 2026-11-29 連続スイープ 1541 #16: クールダウン中は false だけでなく
// cooldown と残り時間を返す。呼び出し元は「失敗」ではなく「しばらく
// 待ってから」と表示できる。従来の ensureSwitchToken は boolean のまま残し、
// 他の呼び出し元（SidebarNav / AccountSwitcher）の挙動は変えない。
export async function ensureSwitchTokenDetailed(account: { username: string; displayName?: string | null; avatarUrl?: string | null }): Promise<EnsureSwitchTokenResult> {
  const username = normalizeUsername(account.username);
  if (!username || typeof window === "undefined") return { ok: false, cooldown: false };
  const saved = readSavedAccounts().find((a) => a.username === username);
  if (saved?.switchToken && getSwitchTokenStatus(saved) === "valid") return { ok: true, cooldown: false };
  const inFlight = ensureInFlight.get(username);
  if (inFlight) return { ok: await inFlight, cooldown: false };
  const last = ensureLastAttemptAt.get(username) ?? 0;
  const retryAfterMs = ENSURE_COOLDOWN_MS - (Date.now() - last);
  if (retryAfterMs > 0) return { ok: false, cooldown: true, retryAfterMs };
  const p = (async () => {
    ensureLastAttemptAt.set(username, Date.now());
    try {
      const res = await cacheCurrentSessionToken(account);
      return res.issued;
    } catch {
      return false;
    } finally {
      ensureInFlight.delete(username);
    }
  })();
  ensureInFlight.set(username, p);
  return { ok: await p, cooldown: false };
}

export async function ensureSwitchToken(account: { username: string; displayName?: string | null; avatarUrl?: string | null }): Promise<boolean> {
  return (await ensureSwitchTokenDetailed(account)).ok;
}

// 2026-12-15 連続スイープ 0741 #5: パスワード変更成功後・復旧
// ログイン後に呼ぶ。サーバーは変更/復旧時点で切替トークンを全削除
// するため、保存済みの旧トークンは失効済み。破棄したうえで即時
// 再発行し、失敗時は missing として次回 ensureSwitchToken の
// 再試行対象にする (クールダウンも解除する)。
export async function reissueSwitchTokenAfterCredentialChange(account: { username: string; displayName?: string | null; avatarUrl?: string | null }): Promise<boolean> {
  const username = normalizeUsername(account.username);
  if (!username || typeof window === "undefined") return false;
  ensureLastAttemptAt.delete(username);
  try {
    const res = await cacheCurrentSessionToken(account, { discardExistingToken: true });
    return res.issued;
  } catch {
    return false;
  }
}

export type ActivateResult = {
  ok: boolean;
  error?: string;
  // activate の HTTP ステータス（401=期限切れ、403=別端末）。UI の出し分け用。
  status?: number;
  // 失敗の種類。expired=期限切れ、other-device=別端末、failed=その他。
  kind?: "expired" | "other-device" | "failed";
  // activate 成功時、ローテーション済みトークンを localStorage に保存できたか。
  // false でも切り替え自体は成功。次回表示時に ensureSwitchToken が
  // 現在のアカウントのトークンを再発行する。
  tokenSaved?: boolean;
};

// 2026-12-18: 同じアカウントへの切り替えは同時に 1 本だけ走らせる。
// 切替トークンは使うたびにサーバー側でローテーションされる (旧トークンは即失効)。
// 二重タップ・複数コンポーネントからの呼び出しで同じトークンの activate が
// 2 本走ると、後着の 401 (旧トークンは失効済み) が、先着が保存した新しい
// トークンを「期限切れ」として消してしまい、毎回パスワード入力になっていた。
// 実行中の呼び出しには同じ Promise を返す。
const activateInFlight = new Map<string, Promise<ActivateResult>>();

export function activateSavedAccount(username: string): Promise<ActivateResult> {
  const key = normalizeUsername(username);
  const running = activateInFlight.get(key);
  if (running) return running;
  const p: Promise<ActivateResult> = activateSavedAccountOnce(username).finally(() => {
    if (activateInFlight.get(key) === p) activateInFlight.delete(key);
  });
  activateInFlight.set(key, p);
  return p;
}

async function activateSavedAccountOnce(username: string): Promise<ActivateResult> {
  const account = readSavedAccounts().find((a) => a.username === normalizeUsername(username));
  if (!account?.switchToken) {
    return { ok: false, error: "この端末に保存されたログインがありません。パスワードを入力してください", kind: "failed" };
  }
  try {
    const res = await fetch("/api/account-switch/activate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ switchToken: account.switchToken, deviceId: ensureDeviceId() }),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      if (res.status === 401) {
        // 期限切れ (401) のときだけ保存トークンを破棄し、状態を expired にする。
        // 2026-11-29 連続スイープ 1541 #7: 破棄の書き込みが失敗しても
        // （容量超過等）expired として返す。従来は write の throw が外側
        // catch に拾われ kind:"failed"／「通信に失敗しました」と誤報し、
        // 期限切れトークンの破棄が走らなかった。
        // 2026-12-18: 保存トークンが、今送ったものから変わっていれば消さない。
        // 別タブ・別の切り替えが、ローテーション済みの新しいトークンを
        // 既に保存している (今の 401 は旧トークンへの応答)。消すと有効な
        // トークンまで失われ、パスワード入力が必要になる。
        const latest = readSavedAccounts().find((a) => a.username === account.username);
        if (latest && latest.switchToken && latest.switchToken !== account.switchToken) {
          return { ok: false, status: 409, kind: "failed", error: "他のタブで切り替え情報が更新されました。もう一度お試しください" };
        }
        try {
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
            switchTokenStatus: "expired",
          });
        } catch {}
        return { ok: false, status: 401, kind: "expired", error: data.error || "切り替えトークンの期限が切れました。パスワードを入力してください" };
      }
      if (res.status === 403) {
        // 別端末 (403) はトークンを破棄しない。再紐付け導線を残すため、
        // 保存トークンはそのままにし、パスワードログインで再発行できるようにする。
        // （旧実装は 403 でも破棄していたため、一度別端末で開くと恒久的に
        // ワンタップ切り替えが壊れていた。設計書 §1.5-5 / §2.3 の修正。）
        return { ok: false, status: 403, kind: "other-device", error: data.error || "別端末のため切り替えできません。パスワードでログインするとこの端末に紐付けられます" };
      }
      // 500 や一時的な通信エラー、429 では消さない（ワンタップ切り替えが
      // 永久に壊れてパスワード必須になるのを防ぐ）。
      return { ok: false, status: res.status, kind: "failed", error: data.error || "切り替えに失敗しました。もう一度お試しください" };
    }
    const data = await res.json().catch(() => ({}));
    // 2026-12-12 連続スイープ 1541 #1: 切替先のセッション Cookie が
    // 設定された後なので、この端末のプッシュ購読を切替先ユーザーへ
    // 付け替える。残すと旧アカウントの通知が届き続ける。失敗しても
    // 切替自体は成功扱い (設定画面の stale 表示から再登録できる)。
    // 2026-12-18: 付け替えは、ローテーション済みの新しい切替トークンを
    // 保存した「後」に行う (下の各 return の直前)。サーバーは旧トークンを
    // 既に失効させているため、付け替えを待つ間にページ遷移・中断が入ると
    // 新トークンを保存できず、次回はパスワード入力になっていた。
    const nextToken = typeof data.switchToken === "string" && data.switchToken ? data.switchToken : account.switchToken;
    // 2026-12-13 連続スイープ 2341 #3: 応答 username が保存行と
    // 食い違う場合は、ローテーション済みトークンを正しい名前の行へ
    // 保存し直す (旧行のプロフィール項目は引き継がない)。切替自体は
    // サーバー側で完了しているため成功として返す。
    const activatedUsername =
      typeof data.username === "string" ? normalizeUsername(data.username) : "";
    if (activatedUsername && activatedUsername !== account.username) {
      const saved = saveAccount({
        username: activatedUsername,
        switchToken: nextToken,
        switchTokenStatus: "valid",
      });
      await transferPushToCurrentUser().catch(() => false);
      return { ok: true, tokenSaved: saved };
    }
    // ローテーション済みトークンの保存は activate の成功と分離して扱う。
    // 保存に失敗しても切り替え自体は成功として扱い、最大 3 回リトライする。
    const tokenSaved = await saveRotatedSwitchToken(account, nextToken);
    if (!tokenSaved) {
      // 旧トークンはサーバー側で既に無効化されているため、状態を expired に
      // して次回はパスワード入力へ誘導する（古いトークンでの再試行を防ぐ）。
      // 現在のアカウントのトークンは次回表示時の ensureSwitchToken が再発行する。
      try {
        saveAccount({ ...account, switchTokenStatus: "expired" });
      } catch {}
    }
    await transferPushToCurrentUser().catch(() => false);
    return { ok: true, tokenSaved };
  } catch {
    return { ok: false, kind: "failed", error: "通信に失敗しました" };
  }
}

// ローテーション済みトークンの保存（最大 3 回リトライ）。保存後に読み返して
// 書き込まれたことを確認する。localStorage が使えない環境（容量超過・
// プライベートモード等）でも activate の成功とは分離して扱う。
async function saveRotatedSwitchToken(account: SavedAccount, nextToken: string): Promise<boolean> {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      saveAccount({ ...account, switchToken: nextToken, switchTokenStatus: "valid", lastUsedAt: new Date().toISOString() });
      const stored = readSavedAccounts().find((a) => a.username === account.username);
      if (stored?.switchToken === nextToken) return true;
    } catch {
      // 保存失敗時は次回リトライする。
    }
    if (attempt < 2) await new Promise((r) => setTimeout(r, 100 * (attempt + 1)));
  }
  return false;
}

// パスワード付き切り替え（設定画面・ログイン画面の共通経路）。
// signIn 成功後に cacheCurrentSessionToken で切替トークンを発行する。
// 403（別端末）でワンタップ切り替えができなかった場合の再紐付け導線でもある:
// パスワードでログインし直すことで、この端末に紐付いた新しいトークンが発行される。
// トークン発行に失敗しても切り替え自体は成功（次回表示時に ensureSwitchToken が再試行する）。
export async function switchAccountWithPassword(username: string, password: string): Promise<{ ok: boolean; error?: string }> {
  const name = normalizeUsername(username);
  if (!name || !password) {
    return { ok: false, error: "切り替えるアカウント名とパスワードを入力してください" };
  }
  // 2026-11-29 連続スイープ 0741 #3: signIn が通信失敗で throw すると
  // 呼び出し元の setSwitchLoading(false) に到達せずボタンが固まる。
  // ここで握りつぶして {ok:false} を返す（ワンタップ切替の
  // activateSavedAccount と同じ扱い）。
  try {
    const res = await signIn("credentials", { username: name, password, redirect: false });
    if (res?.error) {
      return { ok: false, error: "アカウント切り替えに失敗しました" };
    }
    await cacheCurrentSessionToken({ username: name });
    // 2026-12-12 連続スイープ 1541 #1: パスワード切替でもこの端末の
    // プッシュ購読を切替先ユーザーへ付け替える (activate と同じ扱い)。
    await transferPushToCurrentUser().catch(() => false);
  } catch {
    return { ok: false, error: "通信に失敗しました" };
  }
  return { ok: true };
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
