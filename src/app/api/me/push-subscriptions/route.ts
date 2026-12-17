// Web Push 購読の登録・一覧・解除 (2026-12-12 日次 #1 通知班)。
// ブラウザの pushManager.subscribe() が返す { endpoint, keys: { p256dh, auth } }
// を PushSubscription テーブルに保存する。自分の分のみ操作できる。
// 投稿通知の購読 (PostNotifySubscription, /api/me/notify-subscriptions)
// とは別物 (こちらは端末へのプッシュ配信)。
import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";
import { getWebPushPublicKey, isWebPushConfigured } from "@/lib/webPush";
import { lockAccountCredential } from "@/lib/accountCredentialLock";

// 2026-12-12 連続スイープ 1541 #2: endpoint は既知のプッシュサービス
// のホストだけを受け付ける。任意の https URL を保存できると、通知の
// たびにサーバーからその URL へ POST する SSRF / 送信増幅になる。
// 実在の Web Push エンドポイント:
// - Chrome / Edge / Brave 等 (FCM): fcm.googleapis.com
// - Firefox (Mozilla autopush): updates.push.services.mozilla.com
// - Safari (Apple): web.push.apple.com
// - Windows (WNS): <リージョン>.notify.windows.com (サブドメインは1段のみ)
const PUSH_ENDPOINT_HOSTS = new Set([
  "fcm.googleapis.com",
  "updates.push.services.mozilla.com",
  "web.push.apple.com",
]);

function isAllowedPushEndpoint(endpoint: string): boolean {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  if (url.protocol !== "https:") return false;
  // 認証情報付き URL・非標準ポートは正規の購読 endpoint には無い。
  if (url.username || url.password) return false;
  if (url.port && url.port !== "443") return false;
  const host = url.hostname.toLowerCase();
  if (PUSH_ENDPOINT_HOSTS.has(host)) return true;
  // WNS: db5p.notify.windows.com のように1段のサブドメインだけ許可。
  const wnsSuffix = ".notify.windows.com";
  if (host.endsWith(wnsSuffix)) {
    const label = host.slice(0, -wnsSuffix.length);
    return label.length > 0 && !label.includes(".");
  }
  return false;
}

// ユーザーあたりの購読上限。超過分は最古の購読を削除する
// (端末一覧の管理 UI が無いため、400 で弾くと新規端末が登録できなくなる)。
const MAX_PUSH_SUBSCRIPTIONS_PER_USER = 10;

// 自分の購読一覧 (鍵は返さない)。設定画面の登録状態表示用。
export async function GET() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-12-12 連続スイープ 1541 #2: GET/DELETE にもレート制限を付ける。
  if (isRateLimited(`push-subscriptions:get:${session.user.id}`, 30, 60_000)) {
    return NextResponse.json({ error: "リクエストが多すぎます。少し待ってください" }, { status: 429 });
  }
  const subs = await prisma.pushSubscription.findMany({
    where: { userId: session.user.id },
    orderBy: { createdAt: "desc" },
    take: 20,
    select: { id: true, endpoint: true, userAgent: true, createdAt: true },
  });
  return NextResponse.json({
    configured: isWebPushConfigured(),
    publicKey: getWebPushPublicKey(),
    subscriptions: subs.map((s) => ({
      id: s.id,
      // endpoint 全文は秘密情報に近いため末尾だけ返す (表示用)。
      endpointSuffix: s.endpoint.slice(-24),
      userAgent: s.userAgent,
      createdAt: s.createdAt,
    })),
  });
}

// 購読を登録する (同じ endpoint があれば上書き)。
export async function POST(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  if (isRateLimited(`push-subscriptions:${session.user.id}`, 10, 60_000)) {
    return NextResponse.json({ error: "登録回数が多すぎます。少し待ってください" }, { status: 429 });
  }
  let body: any;
  try {
    body = await parseJsonBody(req);
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  const endpoint = typeof body?.endpoint === "string" ? body.endpoint.trim() : "";
  const p256dh = typeof body?.keys?.p256dh === "string" ? body.keys.p256dh.trim() : "";
  const auth = typeof body?.keys?.auth === "string" ? body.keys.auth.trim() : "";
  const userAgent = typeof body?.userAgent === "string" ? body.userAgent.slice(0, 256) : null;
  if (
    endpoint.length > 2048 ||
    !isAllowedPushEndpoint(endpoint) ||
    !p256dh ||
    !auth ||
    p256dh.length > 256 ||
    auth.length > 256 ||
    // 鍵は base64url 文字列のはず。それ以外は不正な購読として弾く。
    !/^[A-Za-z0-9_-]+$/.test(p256dh) ||
    !/^[A-Za-z0-9_-]+$/.test(auth) ||
    // 2026-12-13 連続スイープ 1541 #20: デコード長も検証する。
    // p256dh は非圧縮EC点 65バイト (先頭 0x04)、auth は 16バイトが正規形。
    // 文字列長だけでは短いゴミ鍵が保存され、送信時に毎回失敗していた。
    Buffer.from(p256dh, "base64url").length !== 65 ||
    Buffer.from(p256dh, "base64url")[0] !== 4 ||
    Buffer.from(auth, "base64url").length !== 16
  ) {
    return NextResponse.json({ error: "購読情報が不正です" }, { status: 400 });
  }
  // 2026-12-14 連続スイープ 2341 #15: ローテーション時の旧 endpoint。
  // 新購読の登録成功後に自分の旧行を消す (SW 側の DELETE と二重の手当て。
  // 他ユーザーの行は userId 条件で触らない)。
  const oldEndpoint = typeof body?.oldEndpoint === "string" ? body.oldEndpoint.trim() : "";
  // 2026-12-16 連続スイープ 0741 #1: deviceId は現セッションの
  // LoginSession.deviceId を正とし、クライアント申告 (ヘッダー/Cookie)
  // は一致するときだけ採用する。従来は申告優先で、盗んだセッションで
  // ランダム deviceId の購読を登録すると端末ログアウト後も DM 本文入り
  // Push が届き続けた。セッションに deviceId が無い旧セッションでは
  // null のまま登録する (null 行は端末ログアウト時に消える既存仕様)。
  const claimedDeviceId = (() => {
    const header = req.headers.get("x-xcord-device-id")?.trim().slice(0, 120);
    if (header) return header;
    const cookie = req.headers.get("cookie") || "";
    const part = cookie.split(";").map((v) => v.trim()).find((v) => v.startsWith("xcord.device="));
    if (part) {
      try {
        return decodeURIComponent(part.slice("xcord.device=".length)).trim().slice(0, 120) || null;
      } catch {
        return null;
      }
    }
    return null;
  })();
  const sid = (session.user as any).sid as string | undefined;
  // 2026-12-17 日次 #3: 登録を認証情報ロック内の Tx で行い、現
  // セッション行の存在を再確認する。従来はロック無し upsert で、
  // ログアウト／パスワード変更 (ロック内で購読削除) と競合すると
  // 失効端末の購読が復活し、DM 本文入り Push が届き続けた。
  // sid 無し旧 JWT は現セッションを確認できないため登録しない
  // (アカウント切替トークン発行と同じ扱い。再ログインで紐付く)。
  const sub = await prisma.$transaction(async (tx) => {
    await lockAccountCredential(tx, session.user.id);
    if (!sid) return null;
    const loginSession = await tx.loginSession.findUnique({
      where: { id: sid },
      select: { userId: true, deviceId: true },
    });
    if (!loginSession || loginSession.userId !== session.user.id) return null;
    const sessionDeviceId = loginSession.deviceId ?? null;
    const deviceId =
      sessionDeviceId && (!claimedDeviceId || claimedDeviceId === sessionDeviceId)
        ? sessionDeviceId
        : null;
    const created = await tx.pushSubscription.upsert({
      where: { endpoint },
      // createdAt も更新し、付け替え/再登録した端末を「最新」として扱う
      // (上限超過時の最古削除で今登録した端末が消えないように)。
      // deviceId が取れたときだけ上書きし、取れない再登録で既存の
      // 対応付けを null に戻さない。
      update: {
        userId: session.user.id,
        p256dh,
        auth,
        userAgent,
        createdAt: new Date(),
        ...(deviceId ? { deviceId } : {}),
      },
      create: { userId: session.user.id, endpoint, p256dh, auth, userAgent, deviceId },
    });
    if (oldEndpoint && oldEndpoint !== endpoint && oldEndpoint.length <= 2048) {
      await tx.pushSubscription.deleteMany({
        where: { userId: session.user.id, endpoint: oldEndpoint },
      });
    }
    // 2026-12-12 連続スイープ 1541 #2: ユーザーあたり上限を超えたら
    // 最古の購読から削除する (送信増幅の防止)。
    const excess = await tx.pushSubscription.findMany({
      where: { userId: session.user.id },
      orderBy: { createdAt: "desc" },
      skip: MAX_PUSH_SUBSCRIPTIONS_PER_USER,
      select: { id: true },
    });
    if (excess.length > 0) {
      await tx.pushSubscription.deleteMany({
        where: { id: { in: excess.map((row) => row.id) }, userId: session.user.id },
      });
    }
    return created;
  });
  if (!sub) {
    return NextResponse.json({ error: "セッションが無効です。再ログインしてください" }, { status: 401 });
  }
  return NextResponse.json({ ok: true, id: sub.id });
}

// 購読を解除する (自分の endpoint のみ)。
// 2026-12-13 連続スイープ 0741 #18: endpoint 無し DELETE (= 全端末
// 解除) は廃止。endpoint 必須で、無い場合は 400。
export async function DELETE(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-12-12 連続スイープ 1541 #2: GET/DELETE にもレート制限を付ける。
  if (isRateLimited(`push-subscriptions:delete:${session.user.id}`, 30, 60_000)) {
    return NextResponse.json({ error: "リクエストが多すぎます。少し待ってください" }, { status: 429 });
  }
  let body: any = null;
  try {
    body = await parseJsonBody(req);
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  const endpoint = typeof body?.endpoint === "string" ? body.endpoint.trim() : "";
  if (!endpoint) {
    return NextResponse.json({ error: "endpoint が必要です" }, { status: 400 });
  }
  await prisma.pushSubscription.deleteMany({ where: { userId: session.user.id, endpoint } });
  return NextResponse.json({ ok: true });
}
