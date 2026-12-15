// Web Push 送信 (2026-12-12 日次 #1 通知班)。
// ブラウザ/タブを閉じていても通知を届けるための送信側。Service Worker
// (public/sw.js) が push イベントを受けて OS 通知を表示する。
// 購読情報は PushSubscription テーブル (migration
// 20260722010000_add_push_subscription で作成済み) に保存する。
// VAPID 鍵は環境変数で管理する (NEXT_PUBLIC_VAPID_PUBLIC_KEY /
// VAPID_PRIVATE_KEY / VAPID_SUBJECT)。未設定の環境では送信を
// スキップし、エラーにしない (フォールバック)。
import * as webPush from "web-push";
import { prisma } from "./prisma";

let vapidConfigured = false;

function ensureVapidConfigured(): boolean {
  if (vapidConfigured) return true;
  const publicKey = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
  const privateKey = process.env.VAPID_PRIVATE_KEY;
  if (!publicKey || !privateKey) return false;
  const subject = process.env.VAPID_SUBJECT || "mailto:admin@socialhub.example";
  try {
    webPush.setVapidDetails(subject, publicKey, privateKey);
    vapidConfigured = true;
    return true;
  } catch (err) {
    console.error("[webPush] invalid VAPID keys", err);
    return false;
  }
}

/** VAPID 鍵が設定済みで送信可能な状態かどうか (設定画面の表示用)。 */
export function isWebPushConfigured(): boolean {
  return ensureVapidConfigured();
}

/** 公開鍵 (クライアントの pushManager.subscribe() に渡す。公開情報)。 */
export function getWebPushPublicKey(): string | null {
  return process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY || null;
}

export type WebPushPayload = {
  title: string;
  body: string;
  url?: string;
  tag?: string;
  // 通知種別 (無音内部種別の判定用)。省略時は通常通知として送る。
  type?: string;
};

// 2026-12-12 連続スイープ 1541 #4: 画面側の再取得トリガー専用の
// 無音内部種別。バナー側 (RealtimeConnector の SILENT_INTERNAL_TYPES)
// と同じ集合で、Web Push でも鳴らさない。dm_request_cancelled は
// バナー側の集合に無かったが、同じく DM 画面の再取得トリガー専用
// (dm/[userId] が拾う) のため両側に追加した。
const SILENT_INTERNAL_TYPES = new Set([
  "dm_request_accepted",
  "dm_request_cancelled",
  "friend_request",
  "dm_request",
]);

// 2026-12-12 連続スイープ 2341 #29: 種別ごとの TTL / urgency。
// 従来はオプション無しでライブラリ既定 TTL 2419200 秒 (4 週間) のため、
// オフライン中に溜まった着信・DM が数週間遅れて届き得た。
// 通話は呼び出しが終われば無意味なので 60 秒、DM・メンション・返信は
// 1 日、ゲーム開催は直近の用事なので 1 時間、その他 (いいね等) は
// 1 日で打ち切る。urgency は即時性が要る種別だけ high にする。
export function webPushOptionsForType(type: string | undefined): {
  TTL: number;
  urgency: "very-low" | "low" | "normal" | "high";
} {
  switch (type) {
    case "call":
    case "group_call_started":
      return { TTL: 60, urgency: "high" };
    case "group_call_ended":
      return { TTL: 300, urgency: "normal" };
    // 2026-12-15 連続スイープ 0741 #9: BeReal 合図は送信窓 (30分) を
    // 過ぎたら無意味なため TTL も 30 分で打ち切る (従来は既定の1日)。
    case "bdr_prompt":
      return { TTL: 30 * 60, urgency: "high" };
    case "dm":
    case "mention":
    case "comment":
    case "group_message":
      return { TTL: 24 * 60 * 60, urgency: "high" };
    case "channel_message":
    case "game_hosted":
      return { TTL: 60 * 60, urgency: "normal" };
    default:
      return { TTL: 24 * 60 * 60, urgency: "normal" };
  }
}

/**
 * 指定ユーザーの全購読端末へ Web Push を送る。
 * 送信の成否は呼び出し元の処理を止めないこと (呼び出し側は await せず
 * void で呼ぶ)。購読切れ (410/404) の endpoint は削除する。
 * VAPID 未設定の環境では何もせず { sent: 0, skipped: true } を返す。
 */
export async function sendWebPushToUser(
  userId: string,
  payload: WebPushPayload,
): Promise<{ sent: number; skipped: boolean }> {
  try {
    if (!ensureVapidConfigured()) return { sent: 0, skipped: true };
    if (!userId) return { sent: 0, skipped: true };
    // 2026-12-12 連続スイープ 1541 #4: 無音内部種別はプッシュしない
    // (バナー・OS通知・効果音と同じ抑制)。
    if (payload.type && SILENT_INTERNAL_TYPES.has(payload.type)) {
      return { sent: 0, skipped: true };
    }
    // 2026-12-12 連続スイープ 1541 #4: 「取り込み中」(dnd) の間は
    // プッシュしない。バナー側は currentStatus === "dnd" で抑制して
    // いるが、タブを閉じている間はサーバー側の User.status しか
    // 手がかりが無い。判定に失敗した場合は外側 catch で送信を止める
    // (dnd を無視して鳴らすより安全側)。
    const recipient = await prisma.user.findUnique({
      where: { id: userId },
      select: { status: true },
    });
    if (!recipient || recipient.status === "dnd") return { sent: 0, skipped: true };
    // 2026-12-12 日次 #1 (通知班): オンライン中は Web Push を送らない。
    // ソケット経由のバナー・OS通知が既に届くため、二重通知になる。
    // _presenceControl は server.js が公開する在席情報。存在しない
    // 環境 (next dev 単体など) ではオフライン扱いにして送る
    // (フォールバック)。
    // 2026-12-13 日次 #15: 判定は表示用在席 isOnline ではなく
    // ソケット接続の有無 isConnected を使う。isOnline はオンライン
    // 非表示 (hideOnlineStatus) 中に false になるため、非表示中は
    // バナー・OS通知と Web Push が二重に届いていた。isConnected が
    // 無い古い server.js では isOnline にフォールバックする。
    // 2026-12-15 連続スイープ 0541 #15: 着信 (call / group_call_started)
    // はオンライン抑制の対象外にする。従来はどれか1端末・1タブでも
    // 接続中 (切断直後12秒のオフライン猶予中も含む) だと全購読端末で
    // 抑制され、PCのタブを閉じた直後の着信をスマホでも完全に見逃した。
    // 着信は60秒で無意味になるため、二重通知より到達を優先する
    // (DND 抑制は上のまま)。終了通知は緊急性が無いため従来どおり抑制。
    // 2026-12-15 連続スイープ 0741 #9: BeReal 合図 (bdr_prompt) も
    // オンライン抑制の対象外にする。合図にはソケット/バナー経路が
    // 無いため、従来はタブを開いている購読者に一切届かず当日再送も
    // 無かった。1日1回・tag 付き (同 tag は置換) のため二重表示の
    // 心配も小さい。DND 抑制は上のまま。
    const bypassOnlineSuppression =
      payload.type === "call" ||
      payload.type === "group_call_started" ||
      payload.type === "bdr_prompt";
    try {
      const ctl = (global as any)._presenceControl;
      const connected =
        typeof ctl?.isConnected === "function"
          ? ctl.isConnected(userId)
          : ctl?.isOnline?.(userId);
      if (connected && !bypassOnlineSuppression) return { sent: 0, skipped: true };
    } catch {
      // 在席判定の失敗は送信を止めない。
    }
    const subs = await prisma.pushSubscription.findMany({
      where: { userId },
      // 2026-12-12 連続スイープ 1541 #2: 登録側の上限 (10件) と揃え、
      // 送信側でも上限を付ける (上限導入前の既存行が多くても増幅しない)。
      orderBy: { createdAt: "desc" },
      take: 10,
      select: { id: true, endpoint: true, p256dh: true, auth: true },
    });
    if (subs.length === 0) return { sent: 0, skipped: true };
    const data = JSON.stringify({
      title: payload.title,
      body: payload.body,
      url: payload.url || "/notifications",
      tag: payload.tag || "xcord",
    });
    const expiredIds: string[] = [];
    let sent = 0;
    await Promise.all(
      subs.map(async (s) => {
        try {
          await webPush.sendNotification(
            { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
            data,
            // 2026-12-12 連続スイープ 2341 #29: 種別ごとの TTL / urgency
            // (通話 60 秒など。既定 4 週間の遅延配信を防ぐ)。
            webPushOptionsForType(payload.type),
          );
          sent += 1;
        } catch (err: any) {
          // 410 Gone / 404 Not Found = 購読切れのため削除する。
          // それ以外 (一時的な配信失敗など) は残す。
          const status = err?.statusCode;
          if (status === 410 || status === 404) expiredIds.push(s.id);
          else console.error("[webPush] send failed", status || err?.message || err);
        }
      }),
    );
    if (expiredIds.length > 0) {
      await prisma.pushSubscription.deleteMany({ where: { id: { in: expiredIds } } }).catch(() => {});
    }
    return { sent, skipped: false };
  } catch (err) {
    console.error("[webPush] sendWebPushToUser failed", err);
    return { sent: 0, skipped: true };
  }
}
