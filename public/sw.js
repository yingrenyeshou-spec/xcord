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
  const promise = self.registration.showNotification(data.title || "xcord", {
    body: data.body || "",
    icon: "/icon-192.png",
    badge: "/icon-192.png",
    tag: data.tag || "xcord",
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
      // 同じ pathname のタブを優先し、無ければ同一オリジンの先頭タブを使う。
      const client =
        sameOrigin.find((c) => {
          try {
            return new URL(c.url).pathname === targetUrl.pathname;
          } catch (_) {
            return false;
          }
        }) || sameOrigin[0];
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
