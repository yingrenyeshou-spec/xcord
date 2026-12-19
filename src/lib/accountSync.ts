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

// 2026-12-14 連続スイープ 1941 #1: キャッシュには未送信 (dirty) フラグと
// 更新時刻を持たせる。従来は編集後1秒以内のタブ閉じ／PUT失敗のあと
// 再読込すると、loadDraft がサーバーの旧内容でキャッシュを無条件に
// 上書きし、未送信の編集分が復元不能になっていた。dirty なキャッシュは
// サーバー値で上書きせず、そのまま返して再送する。
type DraftCacheEntry = { draft: AccountDraft; dirty: boolean; updatedAt: number };

function readDraftCacheEntry(userId: string): DraftCacheEntry | null {
  const raw = readCache(draftCacheKey(userId));
  if (!raw) return null;
  const parsed = parseLocalValue(raw);
  if (isRecord(parsed) && typeof parsed.content === "string") {
    return {
      draft: {
        content: parsed.content,
        visibility: typeof parsed.visibility === "string" ? parsed.visibility : undefined,
        replyPolicy: typeof parsed.replyPolicy === "string" ? parsed.replyPolicy : undefined,
        isSensitive: typeof parsed.isSensitive === "boolean" ? parsed.isSensitive : undefined,
      },
      // 旧形式キャッシュ (フラグ無し) は送信済み扱い (サーバー優先の従来動作)。
      dirty: parsed._dirty === true,
      updatedAt: typeof parsed._updatedAt === "number" ? parsed._updatedAt : 0,
    };
  }
  return null;
}

function readDraftCache(userId: string): AccountDraft | null {
  return readDraftCacheEntry(userId)?.draft ?? null;
}

function writeDraftCache(userId: string, draft: AccountDraft, dirty = false): void {
  writeCache(
    draftCacheKey(userId),
    JSON.stringify({ ...draft, _dirty: dirty, _updatedAt: Date.now() })
  );
}

function sameDraft(a: AccountDraft | null, b: AccountDraft): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b);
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
  ensurePageHideFlush();
  // 未送信キャッシュがあればサーバー旧内容で上書きせず、それを返して再送する
  // (PUT が実は届いていて応答だけ失われた場合も同内容の再送で冪等)。
  const cachedEntry = readDraftCacheEntry(userId);
  if (cachedEntry?.dirty) {
    if (draftTimer) clearTimeout(draftTimer);
    draftTimer = null;
    putDraftNow(userId, cachedEntry.draft);
    return cachedEntry.draft;
  }
  const { ok, json } = await fetchJson("/api/account/draft");
  // 取得中に入力が入って未送信キャッシュができていたら、サーバー旧内容で
  // 上書きしない (dirty フラグごと消え、PUT 失敗時に復元不能になっていた)。
  // 取得中にアカウントが切り替わっていたら旧アカウントの下書きは返さない。
  if (lastSeenDraftUserId !== userId) return null;
  const entryAfterFetch = readDraftCacheEntry(userId);
  if (entryAfterFetch?.dirty) {
    if (draftTimer) clearTimeout(draftTimer);
    draftTimer = null;
    putDraftNow(userId, entryAfterFetch.draft);
    return entryAfterFetch.draft;
  }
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
    // pagehide 中に開始しても破棄されないようにする (本文は最大500字で
    // keepalive の 64KB 制限に当たらない)。
    keepalive: true,
  })
    .then(({ ok, status }) => {
      if (ok) {
        // 送信中に新しい編集が入っていなければ未送信フラグを落とす。
        const entry = readDraftCacheEntry(userId);
        if (entry?.dirty && sameDraft(entry.draft, draft)) {
          writeDraftCache(userId, draft, false);
        }
        return;
      }
      // 2026-12-13 連続スイープ 0341 #11: 429 のときは無言で捨てず、
      // 10秒後に再送する (最大6回≒60秒。レート制限の窓は60秒)。
      // 2026-12-14 連続スイープ 1941 #1: 通信失敗 (status 0)・5xx も
      // 同じく再送する。尽きても dirty フラグが残り、次回 loadDraft が
      // サーバー旧内容で上書きせず再送する。
      // 間に新しい入力があればそちらの保存が優先されるため再送しない
      // (draftTimer が立っている／キャッシュが変わっている場合)。
      const retryable = status === 429 || status === 0 || status >= 500;
      if (!retryable || retry >= 6) return;
      if (draftTimer !== null || !sameDraft(readDraftCache(userId), draft)) return;
      pendingDraft = { userId, draft };
      draftTimer = setTimeout(() => {
        draftTimer = null;
        putDraftNow(userId, draft, retry + 1);
      }, status === 429 ? 10_000 : 5_000);
    })
    .catch(() => {
      // fetchJson は例外を投げないため通常ここには来ない。来ても
      // dirty フラグが残るので次回 loadDraft で再送される。
    });
}

// 2026-12-14 連続スイープ 1941 #1/#2: タブを閉じる・隠す直前に保留中の
// デバウンス保存を即時送る (keepalive 付き)。編集後1秒以内のタブ閉じで
// PUT が始まらないまま消える穴を塞ぐ。dirty フラグと二重の保険。
let pageHideFlushRegistered = false;
function ensurePageHideFlush(): void {
  if (pageHideFlushRegistered || typeof window === "undefined") return;
  pageHideFlushRegistered = true;
  const flush = () => flushPendingSaves();
  window.addEventListener("pagehide", flush);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") flush();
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
  ensurePageHideFlush();
  const entry = readDraftCacheEntry(userId);
  const cached = entry?.draft ?? null;
  // 変化なしでも未送信 (dirty) なら再送を予約する (失敗後の再入力なしでも届く)。
  if (sameDraft(cached, draft) && pendingDraft === null && !entry?.dirty) return;
  if (draft.content === "" && (cached === null || cached.content === "")) {
    // 消すものが無い空下書きは送信不要。dirty も立てない。
    writeDraftCache(userId, draft, false);
    return;
  }
  writeDraftCache(userId, draft, true);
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
  // リッチ自動保存が正になった以上、本文キャッシュを未送信扱いのまま
  // 残すと次回 loadDraft が本文のみ PUT を再送して添付等を消すため、
  // dirty だけ落とす (キャッシュ本文自体はフォールバック用に残す)。
  const entry = readDraftCacheEntry(userId);
  if (entry?.dirty) writeDraftCache(userId, entry.draft, false);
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
  } else if (lastSeenDraftUserId !== null) {
    // タイマー無しでも未送信キャッシュが残っていれば送る
    // (再送上限に達した後・pagehide 時の取りこぼし防止)。
    const entry = readDraftCacheEntry(lastSeenDraftUserId);
    if (entry?.dirty) putDraftNow(lastSeenDraftUserId, entry.draft);
  }
}

// --------- アカウントミラー同期 (2026-12-19) ---------
// 背景: ゲーマーレベル (XP・戦績・実績 = xcord.gamestats.v1) やフォートナイトの
// 所有コスメ・V-Bucks、スマブラの名前プロフィール等は localStorage のみにあり、
// migrateLocalToServer の初回取り込み後も継続保存されず、サーバー値の読み戻しも
// 無かった。そのためサイト移行 (origin 変更) でレベルが 1 からになった。
// 対策: ゲーム本体を書き換えず、登録した localStorage キーを束 (bundle) ごとに
// GameProgress へミラーする。ログイン時にサーバーとマージして localStorage へ
// 書き戻し、以後は変更を監視してデバウンス付きで push する。ゲスト時は従来通り
// localStorage のみで動き、ログイン時にアカウントへ引き継ぐ (owner 不一致の
// 場合だけ、別アカウントのローカル値を取り込まない)。
// マージ方針: XP・ベスト・所有物は「減らさない」(max / union)、残高や設定は
// 新しい方 (LWW)。明示リセットは gamestats.resetAt マーカーで伝播する。

export type MirrorStrategy = "lww" | "max" | "union" | "gamestats";
type MirrorKeySpec = { key?: string; prefix?: string; strategy?: MirrorStrategy };

export const MIRROR_BUNDLES: Record<string, MirrorKeySpec[]> = {
  // ゲーマーレベル・XP・戦績・実績・デイリー (減らさない)
  gamestats: [
    { key: "xcord.gamestats.v1", strategy: "gamestats" },
    { key: "xcord.gamestats.resetAt" },
  ],
  // フォートナイト: 所有物は union、残高・設定は LWW
  "fortnite-account": [
    { key: "xcord:fortnite:cosmetics", strategy: "union" },
    { key: "xcord:fortnite:archived", strategy: "union" },
    { key: "xcord:fortnite:currency" },
    { key: "xcord:fortnite:battlepass", strategy: "union" },
    { key: "xcord:fortnite:quests", strategy: "union" },
    { key: "xcord:fortnite:emotes", strategy: "union" },
    { key: "xcord:fortnite:jamtracks", strategy: "union" },
    { key: "xcord:fortnite:bgm-owned", strategy: "union" },
    { key: "xcord:fortnite:shop:purchases", strategy: "union" },
    { key: "xcord:fortnite:shop:returnTickets", strategy: "union" },
    { key: "xcord:fortnite:shop:free-claimed", strategy: "union" },
    { key: "xcord:fortnite:shop:wishlist" },
    { key: "xcord:fortnite:winterfest2026:opened", strategy: "union" },
    { key: "xcord:fortnite:doomsday:faction" },
    { key: "xcord:fortnite:doom-drop", strategy: "union" },
    { key: "xcord:fortnite:first-win", strategy: "max" },
    { key: "xcord:fortnite-stats", strategy: "union" },
    { key: "xcord:fortnite:creative:islands", strategy: "union" },
    { key: "xcord:fortnite:creative:settings" },
    { key: "xcord:fortnite:compete:bookmarks", strategy: "union" },
    { key: "xcord:fortnite:compete:registrations", strategy: "union" },
    { key: "xcord:fortnite:settings" },
    { key: "xcord:fortnite:automaticActions" },
    { key: "xcord:fortnite:lastMode" },
    { key: "xcord:fortnite:strawHat" },
  ],
  // スマブラ: 名前プロフィール・キー設定・ルールセット・ゴールド等
  "fighter-account": [
    { key: "xcord:fighter:name-profiles", strategy: "union" },
    { key: "xcord:fighter:keyconfig" },
    { key: "fighterControlSettings.v1" },
    { key: "fighterPadMapping.v1" },
    { key: "xcord-fighter-rulesets", strategy: "union" },
    { key: "xcord:fighter:gold", strategy: "max" },
    { key: "xcord:fighter:smash-tags", strategy: "union" },
    { key: "xcord:fighter:tag-challenges-claimed", strategy: "union" },
    { key: "xcord-fighter-stage-music" },
    { key: "xcord-fighter-random-stages" },
    { key: "xcord-fighter-fp", strategy: "union" },
    { key: "xcord-fighter-fp-map", strategy: "union" },
    { prefix: "xcord-fighter-mob-best", strategy: "max" },
    { key: "xcord:fighter:ko-stars:v1", strategy: "union" },
    { key: "fighter-custom-balance" },
    { key: "xcord:fighter:secret:rainbow", strategy: "max" },
  ],
  // リズム: 曲×難易度ベスト・コンボ・キー配置・判定オフセット
  "rhythm-account": [
    { prefix: "xcord:rhythm:best:", strategy: "max" },
    { prefix: "xcord:rhythm:bestcombo:", strategy: "max" },
    { key: "xcord:rhythm:prev-rank:v1", strategy: "max" },
    { key: "xcord:rhythm:lanekeys" },
    { key: "xcord:rhythm:judge-offset-ms" },
    { key: "xcord:rhythm:rainbow", strategy: "max" },
  ],
  // その他ゲーム: ベスト・戦績・セーブ・設定 (クリッカー本体は既存配線のため除く)
  "games-account": [
    { key: "xcord.2048.best", strategy: "max" },
    { key: "xcord.snake.best", strategy: "max" },
    { key: "xcord.snake.wrap" },
    { key: "xcord.tabletennis.stats.v1", strategy: "union" },
    { key: "xcord.solitaire.stats", strategy: "union" },
    { key: "xcord.memory.cardback" },
    { key: "xcord:mario:save:v1" },
    { key: "xcord:mario3:save:v1" },
    { key: "xcord.mario.cleared", strategy: "union" },
    { key: "xcord.mario.secret01", strategy: "max" },
    { key: "xcord:tetris-keys" },
    { key: "xcord:tetris-handling" },
    { prefix: "tetris:cpuRecord:", strategy: "union" },
    { key: "xcord.clicker.sound" },
    { key: "xcord.clicker.effects" },
    { key: "xcord:clicker:secret:lucky7", strategy: "max" },
  ],
  // ミュージック: お気に入り・ミックス・プレイリスト
  "music-account": [
    { key: "xcord:music-favorites", strategy: "union" },
    { key: "xcord:music:mixes", strategy: "union" },
    { key: "xcord:illit-playlists", strategy: "union" },
    { key: "xcord:music:recent-searches" },
  ],
};

type MirrorEntry = { raw: string | null; ts: number };
type MirrorEntries = Record<string, MirrorEntry>;

const MIRROR_META_KEY = "xcord.account.mirror.meta.v1";
const MIRROR_POLL_MS = 4000;
const MIRROR_PUSH_DEBOUNCE_MS = 1500;

type MirrorMeta = {
  owner: string | null;
  ts: Record<string, number>;
  deleted: Record<string, number>;
};

function readMirrorMeta(): MirrorMeta {
  const raw = readCache(MIRROR_META_KEY);
  if (raw) {
    const p = parseLocalValue(raw);
    if (isRecord(p)) {
      return {
        owner: typeof p.owner === "string" ? p.owner : null,
        ts: isRecord(p.ts) ? (p.ts as Record<string, number>) : {},
        deleted: isRecord(p.deleted) ? (p.deleted as Record<string, number>) : {},
      };
    }
  }
  return { owner: null, ts: {}, deleted: {} };
}

function writeMirrorMeta(meta: MirrorMeta): void {
  writeCache(MIRROR_META_KEY, JSON.stringify(meta));
}

function strategyFor(bundle: string, localKey: string): MirrorStrategy {
  for (const spec of MIRROR_BUNDLES[bundle] ?? []) {
    if (spec.key === localKey) return spec.strategy ?? "lww";
    if (spec.prefix && localKey.startsWith(spec.prefix)) return spec.strategy ?? "lww";
  }
  return "lww";
}

/** bundle に対応する現在の localStorage キー一覧 (prefix 展開込み)。 */
function localKeysForBundle(bundle: string): string[] {
  const store = storage();
  const out = new Set<string>();
  for (const spec of MIRROR_BUNDLES[bundle] ?? []) {
    if (spec.key) out.add(spec.key);
    if (spec.prefix && store) {
      try {
        for (let i = 0; i < store.length; i++) {
          const k = store.key(i);
          if (k && k.startsWith(spec.prefix)) out.add(k);
        }
      } catch {
        /* 列挙できなくても固定キーは同期する */
      }
    }
  }
  return [...out];
}

function collectLocalEntries(bundle: string, meta: MirrorMeta): MirrorEntries {
  const out: MirrorEntries = {};
  for (const key of localKeysForBundle(bundle)) {
    const raw = readCache(key);
    if (raw !== null) out[key] = { raw, ts: meta.ts[key] ?? 0 };
    else if (meta.deleted[key]) out[key] = { raw: null, ts: meta.deleted[key] };
  }
  // prefix キーの削除墓標も拾う
  for (const [key, ts] of Object.entries(meta.deleted)) {
    if (key in out) continue;
    const belongs = (MIRROR_BUNDLES[bundle] ?? []).some(
      (spec) => spec.key === key || (spec.prefix !== undefined && key.startsWith(spec.prefix)),
    );
    if (belongs) out[key] = { raw: null, ts };
  }
  return out;
}

/** サーバー bundle data -> entries。旧形式 (gamestats 本体直置き) も読む。 */
function parseServerEntries(bundle: string, data: unknown): MirrorEntries {
  if (!isRecord(data)) return {};
  if (isRecord(data.entries)) {
    const out: MirrorEntries = {};
    for (const [k, v] of Object.entries(data.entries)) {
      if (isRecord(v) && (typeof v.raw === "string" || v.raw === null)) {
        out[k] = { raw: v.raw as string | null, ts: typeof v.ts === "number" ? v.ts : 0 };
      }
    }
    return out;
  }
  // 旧 migrate 取り込み分: gamestats は stats オブジェクト直置き
  if (bundle === "gamestats" && typeof data.xp === "number") {
    return { "xcord.gamestats.v1": { raw: JSON.stringify(data), ts: 0 } };
  }
  return {};
}

function numericRaw(raw: string | null): number | null {
  if (raw === null) return null;
  const n = Number(raw);
  if (Number.isFinite(n)) return n;
  const p = parseLocalValue(raw);
  if (isRecord(p) && typeof p.value === "number") return p.value;
  return null;
}

/** union: 配列は和集合、オブジェクトは再帰、数値は max、真偽は OR、文字列は新しい方。 */
function deepUnion(a: unknown, b: unknown, newerIsA: boolean): unknown {
  if (Array.isArray(a) && Array.isArray(b)) {
    const seen = new Set(a.map((x) => JSON.stringify(x)));
    return [...a, ...b.filter((x) => !seen.has(JSON.stringify(x)))];
  }
  if (isRecord(a) && isRecord(b)) {
    const out: Record<string, unknown> = { ...b, ...a };
    for (const k of Object.keys(out)) {
      if (k in a && k in b) out[k] = deepUnion(a[k], b[k], newerIsA);
    }
    return out;
  }
  if (typeof a === "number" && typeof b === "number") return Math.max(a, b);
  if (typeof a === "boolean" && typeof b === "boolean") return a || b;
  return newerIsA ? a : b;
}

/** gamestats 専用マージ: XP・戦績・記録は減らさない。 */
export function mergeGameStatsRaw(aRaw: string, bRaw: string): string {
  const a = parseLocalValue(aRaw);
  const b = parseLocalValue(bRaw);
  if (!isRecord(a)) return bRaw;
  if (!isRecord(b)) return aRaw;
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : 0);
  const out: Record<string, unknown> = { ...b, ...a };
  out.xp = Math.max(num(a.xp), num(b.xp));
  const games: Record<string, unknown> = {};
  const aGames = isRecord(a.games) ? a.games : {};
  const bGames = isRecord(b.games) ? b.games : {};
  for (const k of new Set([...Object.keys(aGames), ...Object.keys(bGames)])) {
    const ga = isRecord(aGames[k]) ? (aGames[k] as Record<string, unknown>) : {};
    const gb = isRecord(bGames[k]) ? (bGames[k] as Record<string, unknown>) : {};
    const rec: Record<string, unknown> = {};
    for (const f of ["played", "wins", "losses", "draws", "streak", "bestStreak"]) {
      rec[f] = Math.max(num(ga[f]), num(gb[f]));
    }
    games[k] = rec;
  }
  out.games = games;
  const records: Record<string, unknown> = {};
  const aRec = isRecord(a.records) ? a.records : {};
  const bRec = isRecord(b.records) ? b.records : {};
  for (const k of new Set([...Object.keys(aRec), ...Object.keys(bRec)])) {
    const va = aRec[k];
    const vb = bRec[k];
    if (typeof va === "number" && typeof vb === "number") {
      // タイム系 (小さいほど良い) は min、それ以外は max
      records[k] = /time/i.test(k) ? Math.min(va, vb) : Math.max(va, vb);
    } else {
      records[k] = typeof va === "number" ? va : vb;
    }
  }
  out.records = records;
  const ach: Record<string, unknown> = {};
  const aAch = isRecord(a.achievements) ? a.achievements : {};
  const bAch = isRecord(b.achievements) ? b.achievements : {};
  for (const k of new Set([...Object.keys(aAch), ...Object.keys(bAch)])) {
    const va = aAch[k];
    const vb = bAch[k];
    ach[k] =
      typeof va === "number" && typeof vb === "number" ? Math.min(va, vb) : typeof va === "number" ? va : vb;
  }
  out.achievements = ach;
  const aDaily = isRecord(a.daily) ? a.daily : null;
  const bDaily = isRecord(b.daily) ? b.daily : null;
  if (aDaily && bDaily) {
    const newer = String(aDaily.date ?? "") >= String(bDaily.date ?? "") ? aDaily : bDaily;
    out.daily = { ...newer, streak: Math.max(num(aDaily.streak), num(bDaily.streak)) };
  } else {
    out.daily = aDaily ?? bDaily;
  }
  return JSON.stringify(out);
}

function mergeEntry(strategy: MirrorStrategy, local: MirrorEntry | undefined, server: MirrorEntry | undefined): MirrorEntry | undefined {
  if (!local) return server;
  if (!server) return local;
  if (local.raw === server.raw) return local.ts >= server.ts ? local : server;
  const ts = Math.max(local.ts, server.ts);
  if (strategy === "max" && local.raw !== null && server.raw !== null) {
    const ln = numericRaw(local.raw);
    const sn = numericRaw(server.raw);
    if (ln !== null && sn !== null) return { raw: ln >= sn ? local.raw : server.raw, ts };
  }
  if (strategy === "gamestats" && local.raw !== null && server.raw !== null) {
    return { raw: mergeGameStatsRaw(local.raw, server.raw), ts };
  }
  if (strategy === "union" && local.raw !== null && server.raw !== null) {
    const lp = parseLocalValue(local.raw);
    const sp = parseLocalValue(server.raw);
    if ((isRecord(lp) || Array.isArray(lp)) && (isRecord(sp) || Array.isArray(sp))) {
      return { raw: JSON.stringify(deepUnion(lp, sp, local.ts >= server.ts)), ts };
    }
  }
  // lww (削除墓標 raw=null もここで判定)
  return local.ts > server.ts ? local : server;
}

function mergeBundleEntries(bundle: string, local: MirrorEntries, server: MirrorEntries): MirrorEntries {
  // 明示リセット: resetAt が相手の gamestats より新しければリセット側を正とする
  if (bundle === "gamestats") {
    const lReset = local["xcord.gamestats.resetAt"];
    const sReset = server["xcord.gamestats.resetAt"];
    const lStats = local["xcord.gamestats.v1"];
    const sStats = server["xcord.gamestats.v1"];
    if (lReset && sStats && lReset.ts > sStats.ts && (!sReset || lReset.ts >= sReset.ts)) return { ...local };
    if (sReset && lStats && sReset.ts > lStats.ts && (!lReset || sReset.ts > lReset.ts)) return { ...server };
  }
  const out: MirrorEntries = {};
  for (const key of new Set([...Object.keys(local), ...Object.keys(server)])) {
    const merged = mergeEntry(strategyFor(bundle, key), local[key], server[key]);
    if (merged) out[key] = merged;
  }
  return out;
}

function entriesEqual(a: MirrorEntries, b: MirrorEntries): boolean {
  const ka = Object.keys(a);
  if (ka.length !== Object.keys(b).length) return false;
  return ka.every((k) => b[k] && a[k].raw === b[k].raw);
}

// ミラー状態 (ログイン中アカウント分)
let mirrorUserId: string | null = null;
let mirrorSnapshot = new Map<string, string | null>(); // localKey -> raw
let mirrorServerEntries = new Map<string, MirrorEntries>(); // bundle -> 最後に確認したサーバー entries
let mirrorDirtyBundles = new Set<string>();
let mirrorWatcherStarted = false;
let mirrorPushTimer: ReturnType<typeof setTimeout> | null = null;
let mirrorSyncing = false;

function snapshotLocal(): Map<string, string | null> {
  const snap = new Map<string, string | null>();
  for (const bundle of Object.keys(MIRROR_BUNDLES)) {
    for (const key of localKeysForBundle(bundle)) snap.set(key, readCache(key));
  }
  return snap;
}

async function pushMirrorBundle(bundle: string): Promise<boolean> {
  const meta = readMirrorMeta();
  const local = collectLocalEntries(bundle, meta);
  const server = mirrorServerEntries.get(bundle) ?? {};
  const merged = mergeBundleEntries(bundle, local, server);
  // マージ結果がローカルと違えば書き戻す (他端末の進捗を取り込む)
  applyEntriesToLocal(merged);
  const { ok } = await fetchJson(`/api/account/progress?game=${encodeURIComponent(bundle)}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ data: { v: 2, entries: merged } }),
    keepalive: true,
  });
  if (ok) {
    mirrorServerEntries.set(bundle, merged);
    mirrorDirtyBundles.delete(bundle);
    mirrorSnapshot = snapshotLocal();
  }
  return ok;
}

function applyEntriesToLocal(entries: MirrorEntries): string[] {
  const changed: string[] = [];
  const store = storage();
  if (!store) return changed;
  const meta = readMirrorMeta();
  for (const [key, entry] of Object.entries(entries)) {
    const cur = readCache(key);
    if (cur === entry.raw) continue;
    try {
      if (entry.raw === null) store.removeItem(key);
      else store.setItem(key, entry.raw);
      changed.push(key);
    } catch {
      /* 書けなくても同期は止めない */
    }
    if (entry.ts > (meta.ts[key] ?? 0)) meta.ts[key] = entry.ts;
    if (entry.raw === null && entry.ts > (meta.deleted[key] ?? 0)) meta.deleted[key] = entry.ts;
  }
  if (changed.length > 0) writeMirrorMeta(meta);
  if (changed.includes("xcord.gamestats.v1") && typeof window !== "undefined") {
    try {
      window.dispatchEvent(new CustomEvent("xcord:gamestats"));
    } catch {
      /* noop */
    }
  }
  return changed;
}

function scheduleMirrorPush(): void {
  if (mirrorPushTimer) clearTimeout(mirrorPushTimer);
  mirrorPushTimer = setTimeout(() => {
    mirrorPushTimer = null;
    void flushMirrorPushes();
  }, MIRROR_PUSH_DEBOUNCE_MS);
}

async function flushMirrorPushes(): Promise<void> {
  if (!mirrorUserId || mirrorSyncing) return;
  for (const bundle of [...mirrorDirtyBundles]) {
    await pushMirrorBundle(bundle).catch(() => false);
  }
}

/** 変更監視: 登録キーの変化を検知して push 予約する。 */
function checkMirrorChanges(): void {
  if (!mirrorUserId) return;
  const meta = readMirrorMeta();
  if (meta.owner !== mirrorUserId) return; // アカウント切替直後は pull 完了まで触らない
  let metaChanged = false;
  for (const bundle of Object.keys(MIRROR_BUNDLES)) {
    for (const key of localKeysForBundle(bundle)) {
      const raw = readCache(key);
      if (!mirrorSnapshot.has(key) && raw === null) continue;
      if (mirrorSnapshot.get(key) === raw) continue;
      mirrorSnapshot.set(key, raw);
      const now = Date.now();
      meta.ts[key] = now;
      if (raw === null) meta.deleted[key] = now;
      else delete meta.deleted[key];
      metaChanged = true;
      mirrorDirtyBundles.add(bundle);
    }
  }
  if (metaChanged) {
    writeMirrorMeta(meta);
    scheduleMirrorPush();
  } else if (mirrorDirtyBundles.size > 0) {
    // 前回 push 失敗 (429 等) の再試行
    scheduleMirrorPush();
  }
}

function startMirrorWatcher(): void {
  if (mirrorWatcherStarted || typeof window === "undefined") return;
  mirrorWatcherStarted = true;
  setInterval(checkMirrorChanges, MIRROR_POLL_MS);
  const flush = () => {
    checkMirrorChanges();
    if (mirrorPushTimer) {
      clearTimeout(mirrorPushTimer);
      mirrorPushTimer = null;
    }
    void flushMirrorPushes();
  };
  window.addEventListener("pagehide", flush);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") flush();
  });
}

/**
 * ログイン時のミラー同期: サーバー全 bundle を取得し、ローカルとマージして
 * 書き戻し、差分を push する。以後の変更は監視して自動 push する。
 * 別アカウントのローカル値 (owner 不一致) は取り込まず、サーバー値を採用する。
 */
export async function syncAccountMirror(userId: string): Promise<{ ok: boolean; changedKeys: string[] }> {
  if (typeof window === "undefined" || !userId) return { ok: false, changedKeys: [] };
  mirrorUserId = userId;
  mirrorSyncing = true;
  try {
    const { ok, json } = await fetchJson("/api/account/progress/all");
    if (!ok || !isRecord(json)) return { ok: false, changedKeys: [] };
    const progress = isRecord(json.progress) ? (json.progress as Record<string, unknown>) : {};
    const meta = readMirrorMeta();
    const foreign = meta.owner !== null && meta.owner !== userId;
    const changedKeys: string[] = [];
    for (const bundle of Object.keys(MIRROR_BUNDLES)) {
      const server = parseServerEntries(bundle, progress[bundle]);
      mirrorServerEntries.set(bundle, server);
      if (foreign) {
        // 別アカウントの端末: ローカルは取り込まずサーバー値を採用する
        changedKeys.push(...applyEntriesToLocal(server));
        continue;
      }
      const local = collectLocalEntries(bundle, meta);
      const merged = mergeBundleEntries(bundle, local, server);
      changedKeys.push(...applyEntriesToLocal(merged));
      if (!entriesEqual(merged, server)) mirrorDirtyBundles.add(bundle);
      mirrorServerEntries.set(bundle, merged);
    }
    const nextMeta = readMirrorMeta();
    nextMeta.owner = userId;
    writeMirrorMeta(nextMeta);
    mirrorSnapshot = snapshotLocal();
    mirrorSyncing = false;
    if (mirrorDirtyBundles.size > 0) await flushMirrorPushes();
    startMirrorWatcher();
    return { ok: true, changedKeys };
  } catch {
    return { ok: false, changedKeys: [] };
  } finally {
    mirrorSyncing = false;
  }
}
