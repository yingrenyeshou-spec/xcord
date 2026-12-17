import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { randomUUID } from "crypto";
import { encode } from "next-auth/jwt";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { getClientIp } from "@/lib/clientIp";
import {
  safeSiteTransferNext,
  siteTransferClientHash,
  siteTransferSecret,
  siteTransferTokenHash,
  verifySiteTransferToken,
} from "@/lib/siteTransfer";

// サイト間ログイン引き継ぎの受付側。
// 署名・期限・宛先ホストを検証し、共有DBで1回だけ消費してから
// セッションcookieを発行する。すでにログイン済みなら上書きしない。
// 失敗時は理由を出さず通常の移動先へ（ログイン画面側で処理される）。

const COOKIE_NAME = `${process.env.NODE_ENV === "production" ? "__Secure-" : ""}next-auth.session-token`;
const MAX_AGE = 60 * 60 * 24 * 30;

function redirectTo(req: NextRequest, next: string) {
  const host = req.headers.get("host") || "";
  const proto = req.headers.get("x-forwarded-proto") || "https";
  return NextResponse.redirect(new URL(next, `${proto}://${host}`), 302);
}

export async function GET(req: NextRequest) {
  const next = safeSiteTransferNext(req.nextUrl.searchParams.get("next"));
  const host = (req.headers.get("host") || "").split(":")[0].toLowerCase();

  // すでにログイン済みなら現在のセッションを上書きしない
  const session = await getServerSession(authOptions).catch(() => null);
  if (session?.user?.id) return redirectTo(req, next);

  const ip = getClientIp(req.headers);
  if (isRateLimited(`site-transfer-accept:${ip}`, 20, 60_000)) {
    return redirectTo(req, next);
  }

  const token = req.nextUrl.searchParams.get("token") || "";
  const secret = siteTransferSecret();
  if (!token || !secret || !process.env.NEXTAUTH_SECRET) return redirectTo(req, next);

  const verified = verifySiteTransferToken(token, host, secret);
  if (!verified.ok) return redirectTo(req, next);
  const { payload } = verified;

  // 1回だけ消費する（原子的更新。並走・再利用・再起動後再利用を防ぐ）
  let consumed = 0;
  try {
    const clientHash = siteTransferClientHash(ip, req.headers.get("user-agent") || "");
    const result = await (prisma as any).siteTransferToken.updateMany({
      where: {
        id: payload.jti,
        userId: payload.uid,
        tokenHash: siteTransferTokenHash(token),
        clientHash,
        usedAt: null,
        expiresAt: { gt: new Date() },
      },
      data: { usedAt: new Date() },
    });
    consumed = result.count;
  } catch {
    return redirectTo(req, next);
  }
  if (consumed !== 1) return redirectTo(req, next);

  const user = await prisma.user
    .findUnique({
      where: { id: payload.uid },
      select: { id: true, username: true, avatarUrl: true, isAdmin: true, isVerified: true },
    })
    .catch(() => null);
  if (!user) return redirectTo(req, next);

  const userAgent = req.headers.get("user-agent") || null;
  const deviceCookie = (req.headers.get("cookie") || "")
    .split(";")
    .map((v) => v.trim())
    .find((v) => v.startsWith("xcord.device="));
  let deviceId: string | null = null;
  if (deviceCookie) {
    try {
      deviceId = decodeURIComponent(deviceCookie.slice("xcord.device=".length)).slice(0, 120) || null;
    } catch {
      deviceId = null;
    }
  }

  let sid: string = randomUUID();
  try {
    if (deviceId) {
      const row = await prisma.loginSession.upsert({
        where: { userId_deviceId: { userId: user.id, deviceId } },
        update: { lastSeenAt: new Date(), userAgent },
        create: { id: sid, userId: user.id, deviceId, userAgent },
      });
      sid = row.id;
    } else {
      await prisma.loginSession.create({ data: { id: sid, userId: user.id, userAgent } });
    }
  } catch {
    return redirectTo(req, next);
  }

  const jwt = await encode({
    token: {
      id: user.id,
      name: user.username,
      email: null,
      picture: user.avatarUrl,
      isAdmin: user.isAdmin,
      isVerified: user.isVerified,
      sid,
    },
    secret: process.env.NEXTAUTH_SECRET as string,
    maxAge: MAX_AGE,
  });
  const res = redirectTo(req, next);
  res.cookies.set(COOKIE_NAME, jwt, {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    secure: process.env.NODE_ENV === "production",
    maxAge: MAX_AGE,
  });
  res.headers.set("Cache-Control", "no-store");
  return res;
}
