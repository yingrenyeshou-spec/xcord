// Web Push 用 Service Worker (2026-12-12 日次 #1 通知班)。
// サーバー (src/lib/webPush.ts) からの push イベントを受けて OS 通知を
// 表示する。ブラウザ/タブを閉じていても届くのが Web Push の要点。
// 通知タップで該当ページを開く (既に開いているタブがあればフォーカス)。
self.addEventListener("push", (event) => {
  let data = { title: "xcord", body: "", url: "/notifications", tag: "xcord" };
  try {
    if (event.data) {
      const parsed = event.data.json();
      if (parsed && typeof parsed === "object") data = { ...data, ...parsed };
    }
  } catch (e) {
    // JSON でなければテキストとして扱う。
    try {
      const text = event.data ? event.data.text() : "";
      if (text) data.body = text;
    } catch (_) {}
  }
  // 2026-12-13 日次 低優先b: renotify: true で、同じ tag (同じ相手・
  // 会話) の2通目以降も音・振動で知らせる。従来は無音で上書きされ
  // 気づけなかった。renotify は tag がある場合のみ有効だが、ここは
  // 常に tag を付けるため問題ない。
  const promise = Promise.all([
    // 2026-12-14 連続スイープ 2341 #15: ローテーション再登録の
    // 再送印が残っていたら、Push 受信のついでに再送を試みる
    // (未ログインで失敗した分がログイン後の最初の Push で直る)。
    retryPendingPushRotation().catch(() => {}),
    self.registration.showNotification(data.title || "xcord", {
      body: data.body || "",
      icon: "/icon-192.png",
      badge: "/icon-192.png",
      tag: data.tag || "xcord",
      renotify: true,
      data: { url: data.url || "/notifications" },
    }),
  ]);
  event.waitUntil(promise);
});

// 2026-12-16 日次 #14: ページ側 (GlobalCallManager) からの依頼で
// 同 tag の通知を閉じる (着信に応答/拒否/キャンセルした後など)。
self.addEventListener("message", (event) => {
  const data = event.data || {};
  if (data.type !== "close-notifications" || !Array.isArray(data.tags)) return;
  const tags = data.tags.filter((t) => typeof t === "string" && t);
  if (tags.length === 0) return;
  event.waitUntil(
    Promise.all(
      tags.map((tag) =>
        self.registration.getNotifications({ tag }).then((list) => {
          list.forEach((n) => n.close());
        }).catch(() => {})
      )
    )
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = (event.notification.data && event.notification.data.url) || "/notifications";
  // 2026-12-12 連続スイープ 1541 #12: 既存タブをフォーカスするだけでなく
  // 該当ページへ navigate する。従来は同 pathname のタブをフォーカス
  // するだけで、別ページを開いているタブしか無い場合は新しいタブが
  // 開き、?message= 等のクエリ違いも反映されなかった。
  const promise = self.clients
    .matchAll({ type: "window", includeUncontrolled: true })
    .then(async (clients) => {
      const targetUrl = new URL(url, self.location.origin);
      const sameOrigin = clients.filter((client) => {
        try {
          return new URL(client.url).origin === targetUrl.origin;
        } catch (_) {
          return false;
        }
      });
      // 2026-12-13 連続スイープ 1541 #19: 同じ pathname のタブだけを使う。
      // 無関係なタブ (編集中・ゲーム中) を navigate で奪わず、新規タブを開く。
      const client = sameOrigin.find((c) => {
        try {
          return new URL(c.url).pathname === targetUrl.pathname;
        } catch (_) {
          return false;
        }
      });
      if (client) {
        try {
          const clientUrl = new URL(client.url);
          const alreadyThere =
            clientUrl.pathname === targetUrl.pathname && clientUrl.search === targetUrl.search;
          if (!alreadyThere && typeof client.navigate === "function") {
            await client.navigate(targetUrl.href);
          }
          return await client.focus();
        } catch (_) {
          // navigate/focus に失敗したら新規タブへフォールバックする。
        }
      }
      if (self.clients.openWindow) return self.clients.openWindow(url);
      return undefined;
    });
  event.waitUntil(promise);
});

// 2026-12-14 連続スイープ 2341 #15: ローテーション再登録に失敗した
// ときの再送印。Cache Storage に {endpoint, keys, oldEndpoint} を残し、
// activate / 次の Push / クライアント側の再登録 (pushClient) で再送する。
// 従来は失敗が握りつぶされ、未ログイン時のローテーションでは死に購読が
// 上限枠を占有し続け、新 endpoint が永遠に登録されなかった。
const PUSH_ROTATION_CACHE = "xcord-push-rotation";
const PUSH_ROTATION_KEY = "/__push-rotation-pending";

async function savePendingPushRotation(payload) {
  try {
    const cache = await caches.open(PUSH_ROTATION_CACHE);
    await cache.put(
      PUSH_ROTATION_KEY,
      new Response(JSON.stringify(payload), { headers: { "Content-Type": "application/json" } })
    );
  } catch (_) {}
}

async function loadPendingPushRotation() {
  try {
    const cache = await caches.open(PUSH_ROTATION_CACHE);
    const res = await cache.match(PUSH_ROTATION_KEY);
    if (!res) return null;
    const data = await res.json();
    return data && typeof data === "object" ? data : null;
  } catch (_) {
    return null;
  }
}

async function clearPendingPushRotation() {
  try {
    const cache = await caches.open(PUSH_ROTATION_CACHE);
    await cache.delete(PUSH_ROTATION_KEY);
  } catch (_) {}
}

// 新 endpoint を登録し、成功したら旧 endpoint 行を DELETE して再送印を
// 消す。失敗 (未ログイン 401・通信断等) したら再送印を残す。
async function registerRotatedSubscription(payload) {
  try {
    const res = await fetch("/api/me/push-subscriptions", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!res.ok) throw new Error("register failed: " + res.status);
    if (payload.oldEndpoint && payload.oldEndpoint !== payload.endpoint) {
      await fetch("/api/me/push-subscriptions", {
        method: "DELETE",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ endpoint: payload.oldEndpoint }),
      }).catch(() => {});
    }
    await clearPendingPushRotation();
    return true;
  } catch (_) {
    await savePendingPushRotation(payload);
    return false;
  }
}

async function retryPendingPushRotation() {
  const pending = await loadPendingPushRotation();
  if (!pending) return;
  // 現在のローカル購読と一致しない印は陳腐化している (ログアウトで
  // 解除済み等)。死に endpoint を次のユーザーに登録しないよう消す。
  let current = null;
  try {
    current = await self.registration.pushManager.getSubscription();
  } catch (_) {}
  if (!current || (pending.endpoint && current.endpoint !== pending.endpoint)) {
    await clearPendingPushRotation();
    return;
  }
  const json = current.toJSON();
  await registerRotatedSubscription({
    endpoint: current.endpoint,
    keys: json.keys,
    userAgent: self.navigator ? self.navigator.userAgent : null,
    oldEndpoint: pending.oldEndpoint || null,
  });
}

self.addEventListener("activate", (event) => {
  event.waitUntil(retryPendingPushRotation().catch(() => {}));
});

// 2026-12-13 連続スイープ 0741 #19: ブラウザが購読をローテーション
// したとき (pushsubscriptionchange) に再購読してサーバーへ登録し
// 直す。ハンドラが無いと古い endpoint への送信が 410 で削除され、
// Push が静かに止まっていた。
self.addEventListener("pushsubscriptionchange", (event) => {
  const promise = (async () => {
    // 2026-12-14 連続スイープ 2341 #15: 旧 endpoint を覚えておき、
    // 再登録成功時にサーバー行を消す (従来は旧行が残り上限枠を占有)。
    const oldEndpoint =
      event.oldSubscription && event.oldSubscription.endpoint
        ? event.oldSubscription.endpoint
        : null;
    let sub = event.newSubscription || null;
    if (!sub) {
      let applicationServerKey =
        event.oldSubscription && event.oldSubscription.options
          ? event.oldSubscription.options.applicationServerKey
          : null;
      if (!applicationServerKey) {
        // 旧購読から鍵が取れない場合はサーバーから公開鍵を取得する。
        try {
          const res = await fetch("/api/me/push-subscriptions", { credentials: "same-origin" });
          if (res.ok) {
            const data = await res.json();
            if (data && data.publicKey) {
              const padding = "=".repeat((4 - (data.publicKey.length % 4)) % 4);
              const b64 = (data.publicKey + padding).replace(/-/g, "+").replace(/_/g, "/");
              const raw = atob(b64);
              const out = new Uint8Array(raw.length);
              for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
              applicationServerKey = out;
            }
          }
        } catch (_) {}
      }
      if (!applicationServerKey) {
        // 鍵が取れず再購読できない場合も再送印を残す (クライアント側の
        // 再登録で oldEndpoint 掃除まで引き継げるようにする)。
        await savePendingPushRotation({ endpoint: null, oldEndpoint });
        return;
      }
      sub = await self.registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey,
      });
    }
    const json = sub.toJSON();
    // 成功時は旧 endpoint DELETE まで、失敗時は再送印を残す
    // (registerRotatedSubscription 内で処理)。
    await registerRotatedSubscription({
      endpoint: sub.endpoint,
      keys: json.keys,
      userAgent: self.navigator ? self.navigator.userAgent : null,
      oldEndpoint,
    });
  })().catch(() => {});
  event.waitUntil(promise);
});
