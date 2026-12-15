// Web Push のクライアント側登録ヘルパー (2026-12-12 日次 #1 通知班)。
// Service Worker 登録 + pushManager.subscribe() + 購読のサーバー登録までを行う。
// VAPID 公開鍵はサーバー (GET /api/me/push-subscriptions) から取得する。

export type PushStatus =
  | "unsupported" // Service Worker / PushManager 非対応のブラウザ
  | "not-configured" // サーバー側で VAPID 鍵が未設定
  | "denied" // OS 通知の許可が拒否されている
  | "off" // 未登録 (許可はある/未設定)
  // 2026-12-12 連続スイープ 1541 #1: ローカル購読はあるがサーバー行が
  // 現在のユーザーのものではない (別アカウントで登録したまま切替/
  // ログインした状態)。このままでは旧アカウントの通知が届き続け、
  // 現アカウントには届かないため「要再登録」として区別する。
  | "stale"
  // 2026-12-15 連続スイープ 0741 #12: 状態取得自体の失敗 (通信断・
  // 429/500 等)。従来は空扱いで "not-configured" に化け、有効化
  // ボタンが消えていた。再試行で回復しうるため区別する。
  | "error"
  | "on"; // 登録済み

// 2026-12-14 連続スイープ 2341 #15: SW のローテーション再登録が
// 失敗したときの再送印 (public/sw.js と同じ Cache 名・キー)。
// クライアント側の再登録成功時に oldEndpoint 掃除を引き継ぎ、印を消す。
const PUSH_ROTATION_CACHE = "xcord-push-rotation";
const PUSH_ROTATION_KEY = "/__push-rotation-pending";

async function pendingOldEndpoint(currentEndpoint: string): Promise<string | null> {
  try {
    if (typeof caches === "undefined") return null;
    const cache = await caches.open(PUSH_ROTATION_CACHE);
    const res = await cache.match(PUSH_ROTATION_KEY);
    if (!res) return null;
    const data = await res.json().catch(() => null);
    if (!data || typeof data.oldEndpoint !== "string" || !data.oldEndpoint) return null;
    // 印の新 endpoint が現在の購読と一致するときだけ引き継ぐ
    // (endpoint 無しの印は鍵取得失敗時で、現在の購読が後継とみなす)。
    if (data.endpoint && data.endpoint !== currentEndpoint) return null;
    return data.oldEndpoint;
  } catch {
    return null;
  }
}

async function clearPendingPushRotation(): Promise<void> {
  try {
    if (typeof caches === "undefined") return;
    const cache = await caches.open(PUSH_ROTATION_CACHE);
    await cache.delete(PUSH_ROTATION_KEY);
  } catch {}
}

// 2026-12-14 連続スイープ 2341 #1: 購読に端末対応付け (deviceId) を
// 付けるため、savedAccounts.ensureDeviceId と同じ xcord.device Cookie
// を読み、無ければ発行する。savedAccounts がこのモジュールを import
// するため、循環 import を避けてここに小さく複製する (Cookie 名と
// 形式は ensureDeviceId と同一に保つこと)。
function ensurePushDeviceId(): string {
  if (typeof document === "undefined") return "";
  const existing = document.cookie.split(";").map((v) => v.trim()).find((v) => v.startsWith("xcord.device="));
  if (existing) {
    try {
      return decodeURIComponent(existing.slice("xcord.device=".length));
    } catch {
      // 壊れた Cookie は無視して新しい deviceId を発行する
    }
  }
  const id =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  document.cookie = `xcord.device=${encodeURIComponent(id)}; Path=/; Max-Age=31536000; SameSite=Lax`;
  return id;
}

function urlBase64ToUint8Array(base64: string): Uint8Array<ArrayBuffer> {
  const padding = "=".repeat((4 - (base64.length % 4)) % 4);
  const b64 = (base64 + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = window.atob(b64);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

export function isPushSupported(): boolean {
  if (typeof window === "undefined") return false;
  return "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
}

export async function getPushStatus(): Promise<{ status: PushStatus; publicKey: string | null; configured: boolean }> {
  if (!isPushSupported()) return { status: "unsupported", publicKey: null, configured: false };
  if (Notification.permission === "denied") return { status: "denied", publicKey: null, configured: false };
  let server: {
    configured?: boolean;
    publicKey?: string | null;
    subscriptions?: { endpointSuffix?: string }[];
  };
  try {
    const res = await fetch("/api/me/push-subscriptions");
    // 2026-12-15 連続スイープ 0741 #12: 取得失敗 (非2xx・通信断・
    // JSON 破損) は「サーバー未設定」と誤表示せず専用ステータスにする。
    if (!res.ok) return { status: "error", publicKey: null, configured: false };
    server = await res.json();
  } catch {
    return { status: "error", publicKey: null, configured: false };
  }
  if (!server.configured || !server.publicKey) {
    return { status: "not-configured", publicKey: null, configured: false };
  }
  try {
    const reg = await navigator.serviceWorker.getRegistration("/sw.js");
    const sub = await reg?.pushManager.getSubscription();
    if (sub) {
      // 2026-12-12 連続スイープ 1541 #1: ローカル購読の有無だけで
      // 「有効」と判定しない。サーバー行 (現ユーザーの購読一覧) に
      // この端末の endpoint 末尾が無ければ、購読は旧アカウントに
      // 紐付いたままなので stale (要再登録) とする。
      const suffix = sub.endpoint.slice(-24);
      const owned = (server.subscriptions || []).some((s) => s?.endpointSuffix === suffix);
      return { status: owned ? "on" : "stale", publicKey: server.publicKey, configured: true };
    }
  } catch {
    // ローカル購読の確認失敗も「無効」と断定せず再試行可能にする。
    return { status: "error", publicKey: server.publicKey, configured: true };
  }
  return { status: "off", publicKey: server.publicKey, configured: true };
}

/** プッシュ通知を有効にする。OS 通知の許可もここで要求する。 */
export async function enablePushNotifications(): Promise<{ ok: boolean; error?: string }> {
  if (!isPushSupported()) return { ok: false, error: "このブラウザはプッシュ通知に対応していません" };
  try {
    const reg = await navigator.serviceWorker.register("/sw.js");
    if (Notification.permission === "default") {
      const perm = await Notification.requestPermission();
      if (perm !== "granted") return { ok: false, error: "通知の許可が得られませんでした" };
    } else if (Notification.permission === "denied") {
      return { ok: false, error: "通知が拒否されています。ブラウザのサイト設定から許可してください" };
    }
    const pushState = await getPushStatus();
    const publicKey = pushState.publicKey;
    if (!publicKey) {
      // 2026-12-15 連続スイープ 0741 #12: 取得失敗と未設定を区別する。
      return {
        ok: false,
        error:
          pushState.status === "error"
            ? "プッシュ通知の状態を取得できませんでした。通信を確認して再試行してください"
            : "サーバー側でプッシュ通知が設定されていません",
      };
    }
    // 2026-12-13 連続スイープ 1541 #18: 既存の正常な購読を覚えておく。
    // サーバー登録に失敗しても、元からあった購読は解除しない
    // (解除すると再登録の手がかりまで消え、旧アカウント付け替えもできなくなる)。
    const preExisting = await reg.pushManager.getSubscription().catch(() => null);
    // 2026-12-13 連続スイープ 0741 #19: VAPID 鍵ローテーション後は
    // 既存購読と鍵が食い違い subscribe が InvalidStateError で失敗
    // する。その場合は既存購読を解除して1回だけ再試行する。
    let sub: PushSubscription;
    // 2026-12-14 連続スイープ 2341 #15: 鍵不一致で解除した旧購読の
    // endpoint。登録成功時にサーバー行も消してもらう。
    let replacedEndpoint: string | null = null;
    try {
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(publicKey),
      });
    } catch (e) {
      // 2026-12-13 連続スイープ 2341 #22: 解除・再試行は鍵不一致の
      // InvalidStateError のときだけ。従来はあらゆる例外 (ネットワーク
      // 断・AbortError 等) で既存の正常な購読まで解除していた。
      if ((e as { name?: unknown } | null)?.name !== "InvalidStateError") throw e;
      const existing = await reg.pushManager.getSubscription().catch(() => null);
      if (!existing) throw e;
      replacedEndpoint = existing.endpoint;
      await existing.unsubscribe().catch(() => {});
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(publicKey),
      });
    }
    const oldEndpoint = replacedEndpoint || (await pendingOldEndpoint(sub.endpoint));
    const res = await fetch("/api/me/push-subscriptions", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-xcord-device-id": ensurePushDeviceId() },
      body: JSON.stringify({
        endpoint: sub.endpoint,
        keys: sub.toJSON().keys,
        userAgent: navigator.userAgent,
        ...(oldEndpoint && oldEndpoint !== sub.endpoint ? { oldEndpoint } : {}),
      }),
    });
    if (!res.ok) {
      // 今回新規作成した購読だけ解除する (既存購読はそのまま残す)。
      if (!preExisting || preExisting.endpoint !== sub.endpoint) {
        await sub.unsubscribe().catch(() => {});
      }
      return { ok: false, error: "購読の登録に失敗しました" };
    }
    await clearPendingPushRotation();
    return { ok: true };
  } catch (e) {
    return { ok: false, error: "プッシュ通知の有効化に失敗しました" };
  }
}

/** プッシュ通知を無効にする (購読解除 + サーバー側の購読削除)。 */
export async function disablePushNotifications(): Promise<{ ok: boolean; error?: string }> {
  try {
    const reg = await navigator.serviceWorker.getRegistration("/sw.js");
    const sub = await reg?.pushManager.getSubscription();
    if (sub) {
      const endpoint = sub.endpoint;
      // 2026-12-15 連続スイープ 0741 #13: 先にサーバー行の削除成功を
      // 確認してからローカル購読を解除する。従来は先に解除し DELETE
      // の成否を見ず成功表示していたため、削除失敗時は死に購読が
      // 上限10枠を占有し続け、再試行の手がかり (endpoint) も消えた。
      // DELETE は自分の行のみ・行が無くても成功 (冪等) のため、
      // stale (別アカウント行) でもここを通ってローカル解除できる。
      const res = await fetch("/api/me/push-subscriptions", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ endpoint }),
      }).catch(() => null);
      if (!res?.ok) {
        return { ok: false, error: "サーバー側の購読削除に失敗しました。通信を確認して再試行してください" };
      }
      const unsubscribed = await sub.unsubscribe().catch(() => false);
      if (!unsubscribed) {
        // サーバー行は消えたがローカル購読が残った状態。再実行すれば
        // DELETE (冪等) → 解除をもう一度試せるため失敗として返す
        // (状態表示は stale になり無効化ボタンも残る)。
        return { ok: false, error: "この端末の購読解除に失敗しました。再試行してください" };
      }
    }
    // 2026-12-13 連続スイープ 0741 #18: ローカル購読が無い場合は
    // 何もしない。従来は endpoint 無し DELETE で自分の全端末の購読
    // が消えていた (この端末で解除済みの状態で押すと他端末も止まる)。
    return { ok: true };
  } catch {
    return { ok: false, error: "プッシュ通知の無効化に失敗しました" };
  }
}

/**
 * ログアウト時にこの端末のプッシュ購読を切り離す
 * (2026-12-12 連続スイープ 1541 #1)。
 * ローカル購読が残ると、ログアウト後も旧アカウントの DM 本文などが
 * OS 通知で届き続ける (共用 PC で危険)。現在のセッションが有効なうちに
 * サーバー行を削除し、ローカル購読も解除する。失敗してもログアウトは
 * 止めない (例外は投げない)。戻り値は切り離した endpoint (無ければ null)。
 * 呼び出し側はこれを /api/auth/logout にも渡し、サーバー側でも行削除を
 * 試みる (DELETE が失敗した場合の二重の手当て)。
 * 他端末の購読には触らない (endpoint 指定の削除のみ)。
 */
export async function detachPushForLogout(): Promise<string | null> {
  try {
    if (!isPushSupported()) return null;
    const reg = await navigator.serviceWorker.getRegistration("/sw.js");
    const sub = await reg?.pushManager.getSubscription();
    if (!sub) return null;
    const endpoint = sub.endpoint;
    await fetch("/api/me/push-subscriptions", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ endpoint }),
    }).catch(() => {});
    await sub.unsubscribe().catch(() => {});
    return endpoint;
  } catch {
    return null;
  }
}

/**
 * アカウント切替後に、この端末の既存購読を現在のユーザーへ付け替える
 * (2026-12-12 連続スイープ 1541 #1)。
 * 購読が旧アカウントに残ると、切替後も旧アカウントの通知が届き続け、
 * 現アカウントには届かない。POST は endpoint の upsert で所有者を
 * 現ユーザーへ更新するため、同じ購読を再送するだけで付け替えになる。
 * ローカル購読が無い (プッシュ未有効化の端末) 場合は何もしない。
 * 失敗しても切替は止めない (例外は投げない。その場合は設定画面で
 * stale 表示になり、再登録ボタンから付け替えできる)。
 */
export async function transferPushToCurrentUser(): Promise<boolean> {
  try {
    if (!isPushSupported()) return false;
    const reg = await navigator.serviceWorker.getRegistration("/sw.js");
    const sub = await reg?.pushManager.getSubscription();
    if (!sub) return false;
    // 2026-12-14 連続スイープ 2341 #15: ローテーション再送印があれば
    // 旧 endpoint 掃除も一緒に済ませる。
    const oldEndpoint = await pendingOldEndpoint(sub.endpoint);
    const res = await fetch("/api/me/push-subscriptions", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-xcord-device-id": ensurePushDeviceId() },
      body: JSON.stringify({
        endpoint: sub.endpoint,
        keys: sub.toJSON().keys,
        userAgent: navigator.userAgent,
        ...(oldEndpoint && oldEndpoint !== sub.endpoint ? { oldEndpoint } : {}),
      }),
    }).catch(() => null);
    if (res?.ok) await clearPendingPushRotation();
    return !!res?.ok;
  } catch {
    return false;
  }
}
