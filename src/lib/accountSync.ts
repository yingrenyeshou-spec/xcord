// アカウント同期ヘルパー (Team C, 2026-11-26)。
// 契約: GET/PUT /api/account/progress?game=<key>、GET /api/account/progress/all、
// GET/PUT /api/account/draft、POST /api/account/migrate (Team B が API 側を実装)。
// 原則: サーバーを正として、localStorage はキャッシュ扱い。保存はデバウンス付き
// 自動保存 (1秒)。表示をブロックしない (読み込みは非同期、失敗時はキャッシュへ
// フォールバックし、画面を止めない)。
// 注意: API が未実装 (404) の間も、localStorage キャッシュへの読み書きは動き、
// 例外を投げない。Team B の API が着いたらそのままサーバー同期が有効になる。
// ゲーム本体への配線はこのファイルではしない (次ラウンド)。

export type GameKey =
  | "clicker"
  | "solitaire"
  | "mario"
  | "mario3"
  | "rhythm"
  | "fortnite"
  | "gamestats"
  | "2048"
  | "snake"
  | "tabletennis"
  | "settings"
  | "fighter";

export const ACCOUNT_SYNC_DEBOUNCE_MS = 1000;
export const ACCOUNT_SYNC_MIGRATED_FLAG = "accountSyncMigrated";

const PROGRESS_CACHE_PREFIX = "xcord.account.progress.cache.";
// 2026-12-13 連続スイープ 1941 #6: 下書きキャッシュはアカウント別キーにする。
// 従来は固定キーで、共用PCでアカウントを切り替えた後に取得が失敗すると
// 前アカウントの本文が復元され、編集すると現アカウントの下書きとして
// PUT されていた。旧固定キーは所有者が不明なため読まずに消す。
const DRAFT_CACHE_PREFIX = "xcord.account.draft.cache.";
const LEGACY_DRAFT_CACHE_KEY = "xcord.account.draft.cache";

// 各ゲームの既存 localStorage キー (Team A 調査が無いため src/ を grep して把握)。
// save: メインのセーブキー。merge: 同じ data に畳み込む追加キー
// (フィールド名 -> localStorage キー)。
const GAME_LOCAL_KEYS: Record<GameKey, { save: string; merge?: Record<string, string> }> = {
  clicker: { save: "xcord.clicker.save" },
  solitaire: { save: "xcord.solitaire.stats" },
  mario: { save: "xcord:mario:save:v1", merge: { cleared: "xcord.mario.cleared" } },
  mario3: { save: "xcord:mario3:save:v1", merge: { cleared: "xcord.mario.cleared" } },
  rhythm: { save: "xcord:rhythm:prev-rank:v1" },
  fortnite: { save: "xcord:fortnite:lastMode" },
  gamestats: { save: "xcord.gamestats.v1" },
  "2048": { save: "xcord.2048.best" },
  snake: { save: "xcord.snake.best" },
  tabletennis: { save: "xcord.tabletennis.stats.v1" },
  settings: { save: "fighterControlSettings.v1", merge: { padMapping: "fighterPadMapping.v1" } },
  // O-NEW133: 定型文の割当・共有範囲 (tauntMessages)。サーバー側の
  // 共有範囲ゲートも GameProgress game="fighter" を引く。
  fighter: { save: "xcord:fighter:taunt-messages.v1" },
};

// リプレイ (xcord.replays.v1 / xcord.replays.online.v1) は容量が大きいため
// 同期対象外 (schema.prisma の GameProgress コメントと同じ方針)。

export const GAME_KEYS = Object.keys(GAME_LOCAL_KEYS) as GameKey[];

function storage(): Storage | null {
  try {
    if (typeof window === "undefined" || !window.localStorage) return null;
    return window.localStorage;
  } catch {
    return null;
  }
}

function readCache(key: string): string | null {
  try {
    return storage()?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

function writeCache(key: string, value: string): void {
  try {
    storage()?.setItem(key, value);
  } catch {
    // プライベートモード等で書けなくても同期自体は止めない。
  }
}

function parseLocalValue(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

// ローカル生値 -> サーバーへ送る data 形。オブジェクトはそのまま、
// スカラー (ベストスコア等の文字列・数値) は { value } で包む。
function normalizeLocalData(raw: string | null, merge?: Record<string, string>): unknown | null {
  if (raw == null) return null;
  const parsed = parseLocalValue(raw);
  const data: Record<string, unknown> = isRecord(parsed) ? { ...parsed } : { value: parsed };
  if (merge) {
    for (const [field, key] of Object.entries(merge)) {
      const extra = readCache(key);
      if (extra != null) data[field] = parseLocalValue(extra);
    }
  }
  return data;
}

async function fetchJson(url: string, init?: RequestInit): Promise<{ ok: boolean; status: number; json: unknown }> {
  if (typeof fetch === "undefined") return { ok: false, status: 0, json: null };
  try {
    const res = await fetch(url, init);
    const json = await res.json().catch(() => null);
    return { ok: res.ok, status: res.status, json };
  } catch {
    return { ok: false, status: 0, json: null };
  }
}

// --------- 進捗 ---------

function progressCacheKey(gameKey: string): string {
  return `${PROGRESS_CACHE_PREFIX}${gameKey}`;
}

function readProgressCache(gameKey: string): unknown | null {
  const raw = readCache(progressCacheKey(gameKey));
  if (!raw) return null;
  const parsed = parseLocalValue(raw);
  if (isRecord(parsed) && "data" in parsed) return parsed.data ?? null;
  return parsed;
}

function writeProgressCache(gameKey: string, data: unknown): void {
  writeCache(progressCacheKey(gameKey), JSON.stringify({ v: 1, data, updatedAt: Date.now() }));
}

/** サーバー優先で進捗を読む。失敗時は localStorage キャッシュを返す。無ければ null。
 * allowCache: false のときは取得失敗時にキャッシュを読まず null を返す
 * (別アカウントの古いキャッシュを誤って採用しないため。クリッカーのマウント時用)。 */
export async function loadProgress(
  gameKey: GameKey | string,
  opts?: { allowCache?: boolean },
): Promise<unknown | null> {
  const { ok, json } = await fetchJson(`/api/account/progress?game=${encodeURIComponent(gameKey)}`);
  if (ok && isRecord(json) && "data" in json) {
    writeProgressCache(gameKey, json.data ?? null);
    return json.data ?? null;
  }
  if (ok && json !== null && json !== undefined) {
    // 契約外の形 (data 直置き) にも寛容に対応する。
    writeProgressCache(gameKey, json);
    return json;
  }
  if (opts?.allowCache === false) return null;
  return readProgressCache(gameKey);
}

const progressTimers = new Map<string, ReturnType<typeof setTimeout>>();
const pendingProgress = new Map<string, unknown>();

function putProgressNow(gameKey: string, data: unknown): void {
  pendingProgress.delete(gameKey);
  void fetchJson(`/api/account/progress?game=${encodeURIComponent(gameKey)}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ data }),
    // beforeunload 中に開始してもページ破棄時に中断されないようにする
    // (超越直後にタブを閉じると tier がサーバーへ届かなかった穴Aの根本対応)。
    // keepalive は 64KB 制限があるが、ゲームの進捗は数KBのため問題ない。
    keepalive: true,
  }).catch(() => {
    // PUT 失敗時はキャッシュに残っているので次回 load で復旧できる。無言でよい。
  });
}

/**
 * 進捗を保存する。localStorage キャッシュは即時更新し、サーバーへの PUT は
 * 1秒デバウンスでまとめる (連続呼び出しは最後の1回だけ送る)。
 * サーバー未実装・通信失敗でも例外を投げない。
 */
export function saveProgress(gameKey: GameKey | string, data: unknown): void {
  const cached = readProgressCache(gameKey);
  if (JSON.stringify(cached ?? null) === JSON.stringify(data ?? null) && !pendingProgress.has(gameKey)) {
    return; // 変化なし: 送らない。
  }
  writeProgressCache(gameKey, data);
  pendingProgress.set(gameKey, data);
  const prev = progressTimers.get(gameKey);
  if (prev) clearTimeout(prev);
  progressTimers.set(
    gameKey,
    setTimeout(() => {
      progressTimers.delete(gameKey);
      putProgressNow(gameKey, data);
    }, ACCOUNT_SYNC_DEBOUNCE_MS)
  );
}

/** 全ゲームの進捗をまとめて読む。失敗時は各ゲームのキャッシュを集めて返す。 */
export async function loadAllProgress(): Promise<Record<string, unknown>> {
  const { ok, json } = await fetchJson("/api/account/progress/all");
  if (ok && isRecord(json)) {
    const progress = isRecord(json.progress) ? (json.progress as Record<string, unknown>) : json;
    for (const [key, data] of Object.entries(progress)) writeProgressCache(key, data);
    return progress;
  }
  const out: Record<string, unknown> = {};
  for (const key of GAME_KEYS) {
    const data = readProgressCache(key);
    if (data !== null && data !== undefined) out[key] = data;
  }
  return out;
}

// --------- 投稿下書き ---------

// 2026-12-13 連続スイープ 1941 #1: アカウント下書きは本文だけでなく
// 公開範囲・返信制限・センシティブも一緒に保存・復元する。従来は本文
// のみの PUT が行全体を既定値 (public/everyone/false) に戻していたため、
// 「自分のみ」で書いてリッチ自動保存 (8秒) 前に閉じると public のまま
// 復元され、気づかず投稿すると意図しない公開になっていた。
export type AccountDraft = {
  content: string;
  visibility?: string;
  replyPolicy?: string;
  isSensitive?: boolean;
};

function draftCacheKey(userId: string): string {
  return `${DRAFT_CACHE_PREFIX}${userId}`;
}

function removeLegacyDraftCache(): void {
  try {
    storage()?.removeItem(LEGACY_DRAFT_CACHE_KEY);
  } catch {
    // 消せなくても読まないので実害はない。
  }
}

function readDraftCache(userId: string): AccountDraft | null {
  const raw = readCache(draftCacheKey(userId));
  if (!raw) return null;
  const parsed = parseLocalValue(raw);
  if (isRecord(parsed) && typeof parsed.content === "string") {
    return {
      content: parsed.content,
      visibility: typeof parsed.visibility === "string" ? parsed.visibility : undefined,
      replyPolicy: typeof parsed.replyPolicy === "string" ? parsed.replyPolicy : undefined,
      isSensitive: typeof parsed.isSensitive === "boolean" ? parsed.isSensitive : undefined,
    };
  }
  return null;
}

function writeDraftCache(userId: string, draft: AccountDraft): void {
  writeCache(draftCacheKey(userId), JSON.stringify(draft));
}

// 最後に確認したアカウント。アカウント切替後に旧アカウントの保留中 PUT が
// 新アカウントへ送られないよう、migrate / load / save のたびに更新し、
// PUT 直前に照合する。
let lastSeenDraftUserId: string | null = null;
let draftTimer: ReturnType<typeof setTimeout> | null = null;
let pendingDraft: { userId: string; draft: AccountDraft } | null = null;

function noteDraftUser(userId: string): void {
  if (lastSeenDraftUserId !== null && lastSeenDraftUserId !== userId) {
    // 切替が判明したら旧アカウントの保留分は捨てる (新アカウントへ送らない)。
    if (draftTimer) clearTimeout(draftTimer);
    draftTimer = null;
    pendingDraft = null;
  }
  lastSeenDraftUserId = userId;
}

/**
 * サーバーの下書き (本文＋公開範囲・返信制限・センシティブ) を読む。
 * 失敗時は同一アカウントのキャッシュだけを返す (無ければ null)。
 * userId が取れない場合はキャッシュもサーバーも読まない
 * (前アカウントの本文を復元しないため)。
 */
export async function loadDraft(userId: string | null | undefined): Promise<AccountDraft | null> {
  removeLegacyDraftCache();
  if (!userId) return null;
  noteDraftUser(userId);
  const { ok, json } = await fetchJson("/api/account/draft");
  if (ok && isRecord(json) && typeof json.content === "string") {
    const draft: AccountDraft = {
      content: json.content,
      visibility: typeof json.visibility === "string" ? json.visibility : undefined,
      replyPolicy: typeof json.replyPolicy === "string" ? json.replyPolicy : undefined,
      isSensitive: typeof json.isSensitive === "boolean" ? json.isSensitive : undefined,
    };
    writeDraftCache(userId, draft);
    return draft;
  }
  if (ok && typeof json === "string") {
    const draft: AccountDraft = { content: json };
    writeDraftCache(userId, draft);
    return draft;
  }
  return readDraftCache(userId);
}

function putDraftNow(userId: string, draft: AccountDraft, retry = 0): void {
  pendingDraft = null;
  // アカウント切替後に旧アカウントの保留分を新アカウントへ送らない。
  if (lastSeenDraftUserId !== null && lastSeenDraftUserId !== userId) return;
  void fetchJson("/api/account/draft", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      content: draft.content,
      visibility: draft.visibility,
      replyPolicy: draft.replyPolicy,
      isSensitive: draft.isSensitive,
    }),
  })
    .then(({ status }) => {
      // 2026-12-13 連続スイープ 0341 #11: 429 のときは無言で捨てず、
      // 10秒後に再送する (最大6回≒60秒。レート制限の窓は60秒)。
      // 間に新しい入力があればそちらの保存が優先されるため再送しない
      // (draftTimer が立っている／キャッシュが変わっている場合)。
      if (status !== 429 || retry >= 6) return;
      if (draftTimer !== null || readDraftCache(userId)?.content !== draft.content) return;
      pendingDraft = { userId, draft };
      draftTimer = setTimeout(() => {
        draftTimer = null;
        putDraftNow(userId, draft, retry + 1);
      }, 10_000);
    })
    .catch(() => {
      // 429 以外の失敗時はキャッシュに残っているので次回 load で復旧できる。
    });
}

/**
 * 下書きを保存する。キャッシュは即時更新し、サーバーへの PUT は 1秒デバウンス。
 * 空文字かつキャッシュも空 (消すものが無い) の場合は送らない。
 * 変化なしの場合も送らない。userId が取れない場合は何もしない。
 */
export function saveDraft(userId: string | null | undefined, draft: AccountDraft): void {
  removeLegacyDraftCache();
  if (!userId) return;
  noteDraftUser(userId);
  const cached = readDraftCache(userId);
  if (JSON.stringify(cached ?? null) === JSON.stringify(draft) && pendingDraft === null) return;
  writeDraftCache(userId, draft);
  if (draft.content === "" && (cached === null || cached.content === "")) return;
  pendingDraft = { userId, draft };
  if (draftTimer) clearTimeout(draftTimer);
  draftTimer = setTimeout(() => {
    draftTimer = null;
    putDraftNow(userId, draft);
  }, ACCOUNT_SYNC_DEBOUNCE_MS);
}

// --------- 初回取り込み ---------

/** localStorage に残っている各ゲームの進捗を、サーバー送信用の形に集める。 */
export function collectLocalProgress(): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [gameKey, keys] of Object.entries(GAME_LOCAL_KEYS)) {
    const data = normalizeLocalData(readCache(keys.save), keys.merge);
    if (data !== null && data !== undefined) out[gameKey] = data;
  }
  return out;
}

export type MigrateResult = {
  ok: boolean;
  skipped: boolean;
  alreadyMigrated: boolean;
  migratedGames: string[];
  draftIncluded: boolean;
  reason?: string;
};

/**
 * 初回ログイン時に一度だけ、localStorage の進捗・下書きをサーバーへ取り込む。
 * フラグはアカウントごとに分ける (userKey 付き。同一ブラウザで別アカウントが
 * ログインしても、その人の取り込みがスキップされないようにする)。
 * userKey 無しの呼び出しは従来の旗 `accountSyncMigrated` を使う。
 * サーバー側が「既存行あり」でスキップを返した場合もフラグだけ立てて終わる。
 * 通信失敗時はフラグを立てず、次回ログイン時に再試行できるようにする。
 */
export async function migrateLocalToServer(userKey?: string): Promise<MigrateResult> {
  const flagKey = userKey ? `${ACCOUNT_SYNC_MIGRATED_FLAG}:${userKey}` : ACCOUNT_SYNC_MIGRATED_FLAG;
  if (readCache(flagKey) === "1") {
    return { ok: true, skipped: true, alreadyMigrated: true, migratedGames: [], draftIncluded: false, reason: "already-migrated" };
  }
  const progress = collectLocalProgress();
  // 2026-12-13 連続スイープ 1941 #6: 下書きは同一アカウントのキャッシュ
  // だけを取り込む (旧固定キーは所有者不明のため読まずに消す)。
  removeLegacyDraftCache();
  if (userKey) noteDraftUser(userKey);
  const draft = userKey ? readDraftCache(userKey)?.content ?? null : null;
  const { ok, status, json } = await fetchJson("/api/account/migrate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ progress, draft: draft ?? null }),
  });
  if (!ok && status === 409) {
    // 409 = サーバー側に既存行あり (スキップ): フラグを立てて終わる。
    writeCache(flagKey, "1");
    return {
      ok: true,
      skipped: true,
      alreadyMigrated: false,
      migratedGames: Object.keys(progress),
      draftIncluded: draft !== null && draft !== "",
      reason: "server-skipped(status=409)",
    };
  }
  if (!ok) {
    // ネットワーク失敗・5xx 等: フラグを立てず、次回ログイン時に再試行する。
    return { ok: false, skipped: false, alreadyMigrated: false, migratedGames: [], draftIncluded: false, reason: status === 0 ? "network-error" : `http-${status}` };
  }
  const skippedByServer = isRecord(json) && json.skipped === true;
  // 2026-12-13 連続スイープ 0741 #10: 上限超過で取り込めなかった分が
  // ある間はローカルの移行済みフラグも立てず、次回ログイン時に
  // 再送できるようにする (サーバー側 progressMigratedAt も未設定)。
  const skippedEntries = isRecord(json) && typeof json.skippedEntries === "number" ? json.skippedEntries : 0;
  if (skippedEntries > 0) {
    return {
      ok: false,
      skipped: false,
      alreadyMigrated: false,
      migratedGames: Object.keys(progress),
      draftIncluded: draft !== null && draft !== "",
      reason: `skipped-entries-${skippedEntries}`,
    };
  }
  writeCache(flagKey, "1");
  return {
    ok: true,
    skipped: skippedByServer,
    alreadyMigrated: false,
    migratedGames: Object.keys(progress),
    draftIncluded: draft !== null && draft !== "",
    reason: skippedByServer ? "server-skipped" : undefined,
  };
}

/**
 * 保留中の下書き PUT を取り消す。本文のみ PUT は自動下書き行全体を
 * 置き換える (画像・投票・追加分が消える) ため、添付等が付いて
 * リッチ自動保存が正になった時点で、デバウンス中の本文のみ PUT が
 * 後から届いてリッチ下書きを潰さないよう呼び出し側が止める。
 * キャッシュはそのまま残す (次回 load のフォールバック用)。
 */
export function cancelPendingDraftSave(userId: string | null | undefined): void {
  if (!userId) return;
  if (pendingDraft !== null && pendingDraft.userId !== userId) return;
  if (draftTimer) clearTimeout(draftTimer);
  draftTimer = null;
  pendingDraft = null;
}

/** 保留中のデバウンス保存を即時送る (テスト用・ページ離脱時の flush 用)。 */
export function flushPendingSaves(): void {
  for (const [gameKey, timer] of [...progressTimers.entries()]) {
    clearTimeout(timer);
    progressTimers.delete(gameKey);
    const data = pendingProgress.get(gameKey);
    if (data !== undefined) putProgressNow(gameKey, data);
  }
  if (draftTimer) {
    clearTimeout(draftTimer);
    draftTimer = null;
    if (pendingDraft !== null) putDraftNow(pendingDraft.userId, pendingDraft.draft);
  }
}
