// /api/presence/activity の裏側のインメモリストア (DB不要)。
// 在席情報と同じく揮発性でよいため、サーバー再起動で消える。globalThis に置く
// ことで、Next.js のモジュール再読込でも同一プロセス内では共有される。
// (server.js の presence とは別系統。server.js に activity 欄が追加されたら
// こちらは廃止して presence 側に寄せること。)

import { ACTIVITY_TTL_MS, type ActivityItem } from "./activity";

const MAX_ITEMS = 3;
const MAX_LABEL_LEN = 120;
const MAX_DETAIL_LEN = 120;
const MAX_USERS = 5000;

type Entry = { items: ActivityItem[]; updatedAt: number };
type Store = Map<string, Entry>;

function getStore(): Store {
  const g = globalThis as unknown as { __xcordActivityStore?: Store };
  if (!g.__xcordActivityStore) g.__xcordActivityStore = new Map();
  return g.__xcordActivityStore;
}

function sanitizeText(v: unknown, max: number): string | null {
  if (typeof v !== "string") return null;
  const cleaned = v.replace(/[\u0000-\u001F\u007F]/g, "").trim();
  if (!cleaned) return null;
  return cleaned.slice(0, max);
}

/** クライアントから来た activities を検証・正規化する。ダメなら null。 */
export function sanitizeActivities(raw: unknown): ActivityItem[] | null {
  if (!Array.isArray(raw)) return null;
  if (raw.length > MAX_ITEMS) return null;
  const out: ActivityItem[] = [];
  for (const it of raw) {
    if (!it || typeof it !== "object") return null;
    const type = (it as { type?: unknown }).type;
    if (type !== "listening" && type !== "playing" && type !== "voice") return null;
    const label = sanitizeText((it as { label?: unknown }).label, MAX_LABEL_LEN);
    if (!label) return null;
    const detail = sanitizeText((it as { detail?: unknown }).detail, MAX_DETAIL_LEN) ?? undefined;
    out.push(detail ? { type, label, detail } : { type, label });
  }
  return out;
}

export function setUserActivities(userId: string, items: ActivityItem[]) {
  const store = getStore();
  if (items.length === 0) {
    store.delete(userId);
    return;
  }
  store.set(userId, { items, updatedAt: Date.now() });
  if (store.size > MAX_USERS) pruneActivities();
}

/** 指定ユーザーのアクティビティを返す。TTL切れは消して返さない。 */
export function getUserActivities(userIds: string[]): Record<string, ActivityItem[]> {
  const store = getStore();
  const now = Date.now();
  const out: Record<string, ActivityItem[]> = {};
  for (const id of [...new Set(userIds)].slice(0, 200)) {
    const e = store.get(id);
    if (!e) continue;
    if (now - e.updatedAt > ACTIVITY_TTL_MS) {
      store.delete(id);
      continue;
    }
    out[id] = e.items;
  }
  return out;
}

export function pruneActivities() {
  const store = getStore();
  const now = Date.now();
  for (const [id, e] of store) {
    if (now - e.updatedAt > ACTIVITY_TTL_MS) store.delete(id);
  }
}
