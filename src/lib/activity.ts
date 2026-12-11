// Discord風アクティビティ表示 (A) のクライアント側ライブラリ。
// 本来はソケットの presence に載せるのが筋だが、server.js の presence は
// { userId, online, status } のみで activity 欄がなく、server.js は別班 (B9) が
// 編集中で触れない。そのため当面は /api/presence/activity (メモリ保持・TTL付き)
// 経由で共有する。サーバー側で presence に activity が載せられるようになったら、
// このファイルの publish 部分だけ `presence:set-activity` の emit に差し替える
// 設計にしてある (表示側・送信元側はそのまま使える)。

export type ActivityType = "listening" | "playing" | "voice";
export type ActivityItem = { type: ActivityType; label: string; detail?: string };

// 表示優先度: ゲーム > 通話 > 音楽 (Discord は複数スタック表示だが、
// メンバー一覧は1行のため最優先の1件を表示し、プロフィールカードでは全件出す)。
const PRIORITY: Record<ActivityType, number> = { playing: 0, voice: 1, listening: 2 };
export const ACTIVITY_TTL_MS = 90_000;
const HEARTBEAT_MS = 45_000;
const MAX_STACK = 3;

export const ACTIVITY_HIDDEN_KEY = "xcord-hide-activity";
export const ACTIVITY_PRIVACY_EVENT = "xcord:activity-privacy-changed";

export function activityIcon(type: ActivityType): string {
  return type === "listening" ? "🎵" : type === "playing" ? "🎮" : "🔊";
}

/** 表示文: 「🎵 ○○を聴いている」「🎮 ○○をプレイ中」「🔊 ○○で通話中」。 */
export function activityText(item: ActivityItem): string {
  const verb = item.type === "listening" ? "を聴いている" : item.type === "playing" ? "をプレイ中" : "で通話中";
  return `${activityIcon(item.type)} ${item.label}${verb}${item.detail ? ` — ${item.detail}` : ""}`;
}

// ---- プライバシー ----
// 2026-12-10 連続スイープ 1541 #1: サーバー側 (User.hideActivity) が正で、
// localStorage はこの端末の送信ゲート用キャッシュ。設定画面が me 読込時に
// サーバー値で同期する。POST /api/presence/activity もサーバー側で破棄するため、
// 他端末のハートビート投稿も hideActivity 設定中は配信されない。
export function isActivityHidden(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return localStorage.getItem(ACTIVITY_HIDDEN_KEY) === "1";
  } catch {
    return false;
  }
}

export function setActivityHidden(hidden: boolean) {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(ACTIVITY_HIDDEN_KEY, hidden ? "1" : "0");
  } catch {}
  window.dispatchEvent(new CustomEvent(ACTIVITY_PRIVACY_EVENT, { detail: { hidden } }));
  // 隠すときは即クリア、公開に戻すときは即再送する。
  if (hidden) void postActivities([]);
  else schedulePublish(0);
}

// ---- 送信元レジストリ ----
// 音楽プレイヤー・ゲーム・ボイスがそれぞれ自分の状態を登録する。
// 変化時のみ送信 + 45秒ハートビート (TTL 90秒切れ防止)。送信は変化時のみ。
const sources = new Map<string, ActivityItem | null>();
let publishTimer: number | null = null;
let heartbeatTimer: number | null = null;
let lastSentJson = "";

export function setActivitySource(key: string, item: ActivityItem | null) {
  const prev = sources.get(key) ?? null;
  if (JSON.stringify(prev) === JSON.stringify(item)) return;
  sources.set(key, item);
  schedulePublish(300);
}

function currentStack(): ActivityItem[] {
  const items: ActivityItem[] = [];
  for (const item of sources.values()) if (item) items.push(item);
  items.sort((a, b) => PRIORITY[a.type] - PRIORITY[b.type]);
  return items.slice(0, MAX_STACK);
}

function schedulePublish(delayMs: number) {
  if (typeof window === "undefined") return;
  if (publishTimer !== null) window.clearTimeout(publishTimer);
  publishTimer = window.setTimeout(() => {
    publishTimer = null;
    void publishNow();
  }, delayMs);
}

async function postActivities(items: ActivityItem[]) {
  try {
    await fetch("/api/presence/activity", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ activities: items }),
      keepalive: true,
    });
  } catch {
    // オフライン時などは無視。次のハートビートで再送される。
  }
}

async function publishNow() {
  const items = isActivityHidden() ? [] : currentStack();
  const json = JSON.stringify(items);
  if (json === lastSentJson) return; // 変化なしなら送らない
  lastSentJson = json;
  await postActivities(items);
  ensureHeartbeat(items.length > 0);
}

function ensureHeartbeat(active: boolean) {
  if (typeof window === "undefined") return;
  if (active && heartbeatTimer === null) {
    heartbeatTimer = window.setInterval(() => {
      // TTL切れを防ぐため45秒ごとに再送する。lastSentJson を空にして強制再送。
      lastSentJson = "";
      void publishNow();
    }, HEARTBEAT_MS);
  } else if (!active && heartbeatTimer !== null) {
    window.clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
}

// プライバシー切替時に即反映する。
if (typeof window !== "undefined") {
  window.addEventListener(ACTIVITY_PRIVACY_EVENT, () => schedulePublish(0));
}
