import { NextRequest, NextResponse } from "next/server";
import { createHash, randomUUID } from "crypto";
import { encode } from "next-auth/jwt";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";

const COOKIE_NAME = `${process.env.NODE_ENV === "production" ? "__Secure-" : ""}next-auth.session-token`;
const MAX_AGE = 60 * 60 * 24 * 30;

export async function POST(req: NextRequest) {
  // トークン総当たり防止 (IP 単位・1分に10回まで)。
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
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
  const deviceId = requestedDeviceId || record.deviceId || null;
  if (record.deviceId && deviceId !== record.deviceId) {
    return NextResponse.json({ error: "このアカウントは別の端末からの切り替え要求です" }, { status: 403 });
  }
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
  const nextRaw = randomUUID().replaceAll("-", "") + randomUUID().replaceAll("-", "");
  const nextHash = createHash("sha256").update(nextRaw).digest("hex");
  await prisma.accountSwitchToken.update({
    where: { id: record.id },
    data: { tokenHash: nextHash, deviceId, lastUsedAt: new Date(), expiresAt: new Date(Date.now() + 14 * 86400000) },
  });
  const res = NextResponse.json({ ok: true, username: record.user.username, switchToken: nextRaw });
  res.cookies.set(COOKIE_NAME, token, { httpOnly: true, sameSite: "lax", path: "/", secure: process.env.NODE_ENV === "production", maxAge: MAX_AGE });
  return res;
}
