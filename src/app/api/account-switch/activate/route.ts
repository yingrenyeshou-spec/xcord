import { getClientIp } from "@/lib/clientIp";
import { NextRequest, NextResponse } from "next/server";
import { createHash, randomUUID } from "crypto";
import { encode } from "next-auth/jwt";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { isSameOriginRequest } from "@/lib/sameOrigin";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";

const COOKIE_NAME = `${process.env.NODE_ENV === "production" ? "__Secure-" : ""}next-auth.session-token`;
const MAX_AGE = 60 * 60 * 24 * 30;

export async function POST(req: NextRequest) {
  // 自オリジン確認 (token ルートと共通の src/lib/sameOrigin.ts)。
  // ミドルウェアは /api/account-switch を CSRF チェックより前に素通り
  // させる (未ログイン時にも呼ばれるため) ので、ここで確認する。
  // switchToken 自体が秘密のため単独での実害は限定的だが、防御の層を増やす。
  if (!isSameOriginRequest(req)) {
    return NextResponse.json({ error: "オリジンが一致しません" }, { status: 403 });
  }
  // トークン総当たり防止 (IP 単位・1分に10回まで)。
  const ip = getClientIp(req.headers);
  if (isRateLimited(`account-switch-activate:${ip}`, 10, 60_000)) {
    return NextResponse.json({ error: "試行回数が多すぎます。しばらくしてからお試しください" }, { status: 429 });
  }
  let body: any;
  try {
    body = await parseJsonBody(req);
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  const raw = body?.switchToken;
  if (typeof raw !== "string" || raw.length < 20) return NextResponse.json({ error: "復帰トークンが必要です" }, { status: 400 });
  const hash = createHash("sha256").update(raw).digest("hex");
  const record = await prisma.accountSwitchToken.findUnique({ where: { tokenHash: hash }, include: { user: true } }).catch(() => null);
  if (!record || record.expiresAt <= new Date()) return NextResponse.json({ error: "このアカウントのログインは期限切れです。パスワードを入力してください" }, { status: 401 });
  const requestedDeviceId = typeof body?.deviceId === "string" ? body.deviceId.trim().slice(0, 120) : "";
  // deviceId が null のレコードの扱い (厳格化):
  // - 未使用 (lastUsedAt が null) の場合のみ、要求 deviceId をそのまま採用して
  //   紐付ける (初回のみ許容。deviceId 無しで発行された旧トークンの救済)。
  // - 既に一度使われているのに deviceId が null の場合、要求 deviceId を
  //   採用して再紐付けすることはしない。初回使用時にも端末情報が無かった
  //   未紐付けトークンであり、任意の端末が後から紐付けできてしまう穴になる
  //   ため、403 としてパスワードでの再ログイン (再発行) を求める。
  // - deviceId 付きのレコードは従来通り一致必須 (403)。
  // 401 (期限切れ) と 403 (別端末) のエラー文言は維持し、クライアントが
  // 区別できるようにする (savedAccounts.ts が 401/403 時のみ保存トークンを
  // 破棄する。ただし 403 時の破棄はクライアント班の改修対象)。
  if (record.deviceId) {
    if (requestedDeviceId !== record.deviceId) {
      return NextResponse.json({ error: "このアカウントは別の端末からの切り替え要求です" }, { status: 403 });
    }
  } else if (record.lastUsedAt) {
    return NextResponse.json({ error: "このアカウントは別の端末からの切り替え要求です" }, { status: 403 });
  }
  const deviceId = requestedDeviceId || record.deviceId || null;
  const userAgent = req.headers.get("user-agent") || null;
  let sid: string = randomUUID();
  if (deviceId) {
    const row = await prisma.loginSession.upsert({ where: { userId_deviceId: { userId: record.userId, deviceId } }, update: { lastSeenAt: new Date(), userAgent }, create: { id: sid, userId: record.userId, deviceId, userAgent } });
    sid = row.id;
  } else {
    await prisma.loginSession.create({ data: { id: sid, userId: record.userId, userAgent } });
  }
  const token = await encode({ token: { id: record.user.id, name: record.user.username, email: null, picture: record.user.avatarUrl, isAdmin: record.user.isAdmin, isVerified: record.user.isVerified, sid }, secret: process.env.NEXTAUTH_SECRET as string, maxAge: MAX_AGE });
  // 使用済みトークンはローテーションして再利用を防止する。
  // なお「旧トークンの即無効化を遅らせる猶予期間」案 (クライアントからの
  // 保存確認まで旧トークンも有効にする) は今回は見送り。理由: 確認用の
  // 新エンドポイントと「旧トークンも有効」な状態管理が要り、猶予中は
  // トークンが 2 本有効になる (再利用リスク) うえ、クライアントは
  // activate 成功直後に同期的に保存してから遷移するため、保存失敗で
  // 新トークンを失う頻度は低く、失った場合の回復経路 (パスワードで
  // ログインし直して再発行) も既にある。クライアント側の保存リトライは
  // クライアント班の改修対象。
  const nextRaw = randomUUID().replaceAll("-", "") + randomUUID().replaceAll("-", "");
  const nextHash = createHash("sha256").update(nextRaw).digest("hex");
  // 2026-11-29 日次 #8: 旧ハッシュを条件にした更新にする。2タブが同じトークンで
  // 同時に activate すると、従来は両方成功して後勝ちのハッシュだけが残り、
  // 先に成功したタブの新トークンが失われていた。競合した側は 409 で返す
  // (先に成功したタブが新しいトークンを持っているため、そちらで切り替え直せる)。
  const rotated = await prisma.accountSwitchToken.updateMany({
    where: { id: record.id, tokenHash: hash },
    data: { tokenHash: nextHash, deviceId, lastUsedAt: new Date(), expiresAt: new Date(Date.now() + 14 * 86400000) },
  });
  if (rotated.count === 0) {
    return NextResponse.json({ error: "他のタブで切り替えが完了しました。もう一度お試しください" }, { status: 409 });
  }
  const res = NextResponse.json({ ok: true, username: record.user.username, switchToken: nextRaw });
  res.cookies.set(COOKIE_NAME, token, { httpOnly: true, sameSite: "lax", path: "/", secure: process.env.NODE_ENV === "production", maxAge: MAX_AGE });
  return res;
}
