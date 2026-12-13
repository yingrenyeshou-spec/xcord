// OS ネイティブ通知 (new Notification) の参照管理。
// 2026-11-24 calls-persist N-3: 従来は new Notification の参照を保持せず、
// バナー・着信が消えても OS 通知センター側が残り続けた。タグ単位で参照を
// 保持し、着信クリア・バナー消去時に close() できるようにする。
// 同じタグの通知が来たら古い方を閉じてから作り直す（OS 側の重複防止）。

const live = new Map<string, Notification>();

export function showOsNotification(
  title: string,
  body: string,
  tag?: string,
  href?: string,
): void {
  if (typeof window === "undefined" || !("Notification" in window) || Notification.permission !== "granted") return;
  // 画面を見ている時はバナーで十分。バックグラウンドの時だけ OS 通知を出す
  if (document.visibilityState === "visible" && document.hasFocus()) return;
  try {
    if (tag) closeOsNotification(tag);
    const n = new Notification(title, { body, tag });
    n.onclick = () => {
      window.focus();
      if (href) window.location.assign(href);
      n.close();
    };
    if (tag) {
      live.set(tag, n);
      // 2026-12-13 連続スイープ 1541 #21: ユーザーがOS側で閉じたら参照も消す
      // (Mapに閉じた通知が溜まり続けるのを防ぐ)。同タグの新しい通知で
      // 置き換わっていた場合は消さない。
      n.onclose = () => {
        if (live.get(tag) === n) live.delete(tag);
      };
    }
  } catch {}
}

/** タグ指定で OS 通知を閉じる。タグ無しは何もしない。 */
export function closeOsNotification(tag?: string): void {
  if (!tag) return;
  const n = live.get(tag);
  if (n) {
    try {
      n.close();
    } catch {}
    live.delete(tag);
  }
}

/** 指定プレフィックスの OS 通知をまとめて閉じる（例: "call-"）。 */
export function closeOsNotificationsByPrefix(prefix: string): void {
  for (const [tag, n] of [...live.entries()]) {
    if (tag.startsWith(prefix)) {
      try {
        n.close();
      } catch {}
      live.delete(tag);
    }
  }
}
