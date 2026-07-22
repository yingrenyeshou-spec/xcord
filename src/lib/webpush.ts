import webpush from "web-push";
import { prisma } from "./prisma";
import { logger } from "./logger";

/**
 * Web Push (PWA) 通知の送信ロジック。
 *
 * これまでは pushNotification() が Socket.IO でしかプッシュしておらず、
 * タブ/ブラウザを閉じている・画面をロックしているユーザーには一切通知が届かなかった。
 * (manifest.json はあったが Service Worker が存在せず、バックグラウンド配信の受け口が無かった)
 *
 * VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY が未設定の環境(ローカル動作確認など)では
 * 何もせずに早期returnし、既存のSocket.IO通知だけで動作するようフォールバックする。
 */
const vapidPublicKey = process.env.VAPID_PUBLIC_KEY || process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
const vapidPrivateKey = process.env.VAPID_PRIVATE_KEY;
const vapidSubject = process.env.VAPID_SUBJECT || "mailto:admin@example.com";

let configured = false;
function ensureConfigured() {
  if (configured) return true;
  if (!vapidPublicKey || !vapidPrivateKey) return false;
  webpush.setVapidDetails(vapidSubject, vapidPublicKey, vapidPrivateKey);
  configured = true;
  return true;
}

export function isWebPushEnabled() {
  return !!(vapidPublicKey && vapidPrivateKey);
}

export interface WebPushPayload {
  title: string;
  body: string;
  tag?: string;
  url?: string;
  icon?: string;
}

/**
 * 指定ユーザーの全端末(複数ブラウザ/複数デバイス)に Web Push を送信する。
 * 期限切れ/削除済み(410 Gone, 404 Not Found)の購読は自動でDBから削除し、
 * 無効な購読へ送信し続けてログが埋まる問題を防ぐ。
 */
export async function sendWebPushToUser(userId: string, payload: WebPushPayload) {
  if (!ensureConfigured()) return;

  const subs = await prisma.pushSubscription.findMany({ where: { userId } });
  if (subs.length === 0) return;

  const body = JSON.stringify(payload);

  await Promise.all(
    subs.map(async (sub) => {
      try {
        await webpush.sendNotification(
          { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
          body
        );
      } catch (err: any) {
        const statusCode = err?.statusCode;
        if (statusCode === 404 || statusCode === 410) {
          // 購読が失効している(ユーザーが通知をブロック/ブラウザデータ削除など)。
          // 次回以降ムダな送信をしないよう削除する。
          await prisma.pushSubscription.delete({ where: { id: sub.id } }).catch(() => {});
        } else {
          logger.warn("web-push send failed", { userId, statusCode, message: err?.message });
        }
      }
    })
  );
}
