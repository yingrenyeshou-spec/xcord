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
  const promise = self.registration.showNotification(data.title || "xcord", {
    body: data.body || "",
    icon: "/icon-192.png",
    badge: "/icon-192.png",
    tag: data.tag || "xcord",
    renotify: true,
    data: { url: data.url || "/notifications" },
  });
  event.waitUntil(promise);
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

// 2026-12-13 連続スイープ 0741 #19: ブラウザが購読をローテーション
// したとき (pushsubscriptionchange) に再購読してサーバーへ登録し
// 直す。ハンドラが無いと古い endpoint への送信が 410 で削除され、
// Push が静かに止まっていた。
self.addEventListener("pushsubscriptionchange", (event) => {
  const promise = (async () => {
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
      if (!applicationServerKey) return;
      sub = await self.registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey,
      });
    }
    const json = sub.toJSON();
    await fetch("/api/me/push-subscriptions", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ endpoint: sub.endpoint, keys: json.keys, userAgent: self.navigator ? self.navigator.userAgent : null }),
    });
  })().catch(() => {});
  event.waitUntil(promise);
});
