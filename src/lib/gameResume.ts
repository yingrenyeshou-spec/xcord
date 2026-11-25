// ゲームの途中再開フレームワーク (チケット cmwvfuu1e 対応)。
// - /games のゲームはページを離れるとアンマウントされ、内部状態は消える。
//   そこで「ゲームID + 保存時刻 + 状態JSON」を localStorage に残し、
//   ハブの「つづきから再開」で同じ状態から遊び直せるようにする。
// - 戦績・XP・実績 (xcord.gamestats.v1) とは別キー。保存先はローカルのみ。
// - localStorage が使えない・壊れている環境でもゲーム自体は遊べるよう、
//   すべての操作は try/catch で囲み、失敗時は false / null を返す。
// - React に依存しない純粋な関数群なので、node プローブからも直接検証できる。
"use client";

export const RESUME_KEY_PREFIX = "xcord.game.resume.v1.";
/** 保存を表示・復元する期限。7日以上前のセッションは古いものとして破棄する。 */
export const RESUME_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** 1セッションあたりの容量上限。超える状態は保存しない (localStorage 枯渇防止)。 */
export const RESUME_MAX_BYTES = 64 * 1024;

export type ResumeSession<T = unknown> = {
  v: 1;
  gameId: string;
  savedAt: number;
  state: T;
};

export type ResumeSummary = { gameId: string; savedAt: number };

function keyFor(gameId: string): string {
  return `${RESUME_KEY_PREFIX}${gameId}`;
}

function byteLength(text: string): number {
  try {
    return new TextEncoder().encode(text).length;
  } catch {
    return text.length;
  }
}

function storage(): Storage | null {
  try {
    if (typeof window === "undefined" || !window.localStorage) return null;
    return window.localStorage;
  } catch {
    return null;
  }
}

function isQuotaError(e: unknown): boolean {
  return (
    typeof e === "object" &&
    e !== null &&
    ((e as { name?: unknown }).name === "QuotaExceededError" ||
      (e as { code?: unknown }).code === 22 ||
      (e as { code?: unknown }).code === 1014)
  );
}

/** ほかのゲームの保存のうち最も古いものを1件消す (容量不足時の退避用)。 */
function evictOldestExcept(store: Storage, exceptGameId: string): boolean {
  let oldestKey: string | null = null;
  let oldestAt = Number.POSITIVE_INFINITY;
  for (let i = 0; i < store.length; i++) {
    const k = store.key(i);
    if (!k || !k.startsWith(RESUME_KEY_PREFIX) || k === keyFor(exceptGameId)) continue;
    try {
      const parsed = JSON.parse(store.getItem(k) ?? "") as Partial<ResumeSession>;
      const at = typeof parsed?.savedAt === "number" ? parsed.savedAt : 0;
      if (at < oldestAt) {
        oldestAt = at;
        oldestKey = k;
      }
    } catch {
      // 読めないものは壊れているので消してよい
      oldestKey = k;
      oldestAt = -1;
      break;
    }
  }
  if (!oldestKey) return false;
  try {
    store.removeItem(oldestKey);
    return true;
  } catch {
    return false;
  }
}

/**
 * 途中状態を保存する。成功したら true。
 * - JSON化できない・上限 (64KB) を超える状態は保存しない (false)。
 * - 容量不足 (QuotaExceededError) のときは、ほかのゲームの最も古い保存を
 *   1件だけ消して1回だけ再試行する。それでも入らなければ false。
 */
export function saveResume<T>(gameId: string, state: T): boolean {
  const store = storage();
  if (!store || !gameId) return false;
  let json: string;
  try {
    json = JSON.stringify({ v: 1, gameId, savedAt: Date.now(), state } satisfies ResumeSession<T>);
  } catch {
    return false;
  }
  if (byteLength(json) > RESUME_MAX_BYTES) return false;
  const key = keyFor(gameId);
  try {
    store.setItem(key, json);
    return true;
  } catch (e) {
    if (!isQuotaError(e)) return false;
    if (!evictOldestExcept(store, gameId)) return false;
    try {
      store.setItem(key, json);
      return true;
    } catch {
      return false;
    }
  }
}

/**
 * 保存された途中状態を読む。次の場合は null を返し、残っている保存は消す。
 * - 保存がない / JSON が壊れている / 形が違う (v・gameId・savedAt・state の不一致)
 * - 保存が古い (7日以上前)
 */
export function loadResume<T>(gameId: string): ResumeSession<T> | null {
  const store = storage();
  if (!store || !gameId) return null;
  const key = keyFor(gameId);
  let raw: string | null;
  try {
    raw = store.getItem(key);
  } catch {
    return null;
  }
  if (raw === null) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    try {
      store.removeItem(key);
    } catch {
      /* noop */
    }
    return null;
  }
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    (parsed as { v?: unknown }).v !== 1 ||
    (parsed as { gameId?: unknown }).gameId !== gameId ||
    typeof (parsed as { savedAt?: unknown }).savedAt !== "number" ||
    !("state" in (parsed as Record<string, unknown>))
  ) {
    try {
      store.removeItem(key);
    } catch {
      /* noop */
    }
    return null;
  }
  const session = parsed as ResumeSession<T>;
  if (Date.now() - session.savedAt > RESUME_TTL_MS) {
    try {
      store.removeItem(key);
    } catch {
      /* noop */
    }
    return null;
  }
  return session;
}

/** 保存を破棄する。 */
export function clearResume(gameId: string): void {
  const store = storage();
  if (!store || !gameId) return;
  try {
    store.removeItem(keyFor(gameId));
  } catch {
    /* noop */
  }
}

/** 保存があるかどうか (期限切れ・破損したものはここでは消さず、loadResume に任せる)。 */
export function hasResume(gameId: string): boolean {
  return loadResume(gameId) !== null;
}

/**
 * 途中保存があるゲームの一覧 (新しい順)。期限切れ・破損したものは読み飛ばして消す。
 * ハブの「つづきから」バッジ表示用。
 */
export function listResumes(): ResumeSummary[] {
  const store = storage();
  if (!store) return [];
  const out: ResumeSummary[] = [];
  const stale: string[] = [];
  for (let i = 0; i < store.length; i++) {
    const k = store.key(i);
    if (!k || !k.startsWith(RESUME_KEY_PREFIX)) continue;
    const gameId = k.slice(RESUME_KEY_PREFIX.length);
    if (!gameId) continue;
    let raw: string | null = null;
    try {
      raw = store.getItem(k);
    } catch {
      continue;
    }
    if (raw === null) continue;
    try {
      const parsed = JSON.parse(raw) as Partial<ResumeSession>;
      if (
        parsed?.v !== 1 ||
        parsed?.gameId !== gameId ||
        typeof parsed?.savedAt !== "number" ||
        !("state" in parsed)
      ) {
        stale.push(k);
        continue;
      }
      if (Date.now() - parsed.savedAt > RESUME_TTL_MS) {
        stale.push(k);
        continue;
      }
      out.push({ gameId, savedAt: parsed.savedAt });
    } catch {
      stale.push(k);
    }
  }
  for (const k of stale) {
    try {
      store.removeItem(k);
    } catch {
      /* noop */
    }
  }
  out.sort((a, b) => b.savedAt - a.savedAt);
  return out;
}

/** 保存時刻を「3分前」「2時間前」「1日前」のような表示にする。 */
export function formatResumeAge(savedAt: number, now: number = Date.now()): string {
  const diff = Math.max(0, now - savedAt);
  const min = Math.floor(diff / 60_000);
  if (min < 1) return "たった今";
  if (min < 60) return `${min}分前`;
  const hours = Math.floor(min / 60);
  if (hours < 24) return `${hours}時間前`;
  const days = Math.floor(hours / 24);
  return `${days}日前`;
}
