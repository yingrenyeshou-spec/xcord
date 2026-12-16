import { NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import { randomUUID } from "crypto";
import { prisma } from "@/lib/prisma";
import { checkRateLimited, recordRateLimitHit, resetRateLimit } from "@/lib/rateLimit";
import { getClientIp } from "@/lib/clientIp";
import { isJsonBodyTooLargeError, parseJsonBody } from "@/lib/safeJson";
import {
  corsPreflightResponse,
  issueTetrisStandaloneToken,
  withCors,
} from "@/lib/tetrisStandaloneAuth";

// テトリス独立サイト (別ドメイン) 用ログイン (2026-12-15)。
// 既存アカウントの ID/パスワードを検証し、7 日有効の Bearer トークンを
// 発行する。新規登録は無い。判定は src/lib/auth.ts の authorize と同じ:
// username 小文字化・bcrypt 照合・失敗だけ数えるレート制限
// (login:ip 30回/分・login:ip-user 5回/分、成功時 ip-user リセット、
// DB 障害は 401 扱いで失敗に数えない)。
// 成功時は LoginSession 行を作り、その sid をトークンに入れるため、
// ログアウト (行削除) で独立サイト側のトークンも失効する。
// CORS は CORS_ALLOWED_ORIGINS のリストにある Origin のみ。

const CORS_METHODS = "POST, OPTIONS";

export async function OPTIONS(req: Request) {
  return corsPreflightResponse(req, CORS_METHODS);
}

export async function POST(req: Request) {
  const respond = (body: unknown, status: number) =>
    withCors(
      NextResponse.json(body, {
        status,
        headers: { "Cache-Control": "no-store" },
      }),
      req,
      CORS_METHODS,
    );

  let body: unknown;
  try {
    body = await parseJsonBody(req);
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return respond({ error: "payload-too-large" }, 413);
    throw e;
  }
  const rawUsername =
    body && typeof body === "object" ? (body as { username?: unknown }).username : undefined;
  const rawPassword =
    body && typeof body === "object" ? (body as { password?: unknown }).password : undefined;
  if (typeof rawUsername !== "string" || typeof rawPassword !== "string"
    || !rawUsername || !rawPassword) {
    // authorize と同じく、欠けている場合はレート制限に数えず 401。
    return respond({ error: "invalid-credentials" }, 401);
  }
  const username = rawUsername.toLowerCase();
  const ip = getClientIp(req.headers);
  const ipKey = `login:ip:${ip}`;
  const ipUserKey = `login:ip-user:${ip}:${username}`;
  if (checkRateLimited(ipKey, 30, 60_000) || checkRateLimited(ipUserKey, 5, 60_000)) {
    return respond({ error: "rate-limited" }, 429);
  }
  // 2026-12-16 連続スイープ 0941 #4: 成功にも上限を付ける。従来は
  // 失敗だけ数え成功でリセットしていたため、正しいパスワードの連打で
  // bcrypt 照合 + LoginSession 行 + トークン発行を無制限に量産できた。
  // 成功はユーザー 10回/分・IP 30回/分まで (通常の再ログインは十分収まる)。
  const successUserKey = `login-success:user:${username}`;
  const successIpKey = `login-success:ip:${ip}`;
  if (checkRateLimited(successUserKey, 10, 60_000) || checkRateLimited(successIpKey, 30, 60_000)) {
    return respond({ error: "rate-limited" }, 429);
  }
  const recordLoginFailure = () => {
    recordRateLimitHit(ipKey);
    recordRateLimitHit(ipUserKey);
  };
  // 巨大入力での DB 検索・bcrypt 計算を避ける上限 (正規の ID/パスワードは
  // これより十分短い)。超過は認証失敗として数える。
  if (username.length > 128 || rawPassword.length > 1024) {
    recordLoginFailure();
    return respond({ error: "invalid-credentials" }, 401);
  }

  let user: {
    id: string;
    username: string;
    displayName: string;
    passwordHash: string;
    isAdmin: boolean;
    isVerified: boolean;
  } | null;
  try {
    user = await prisma.user.findUnique({
      where: { username },
      select: {
        id: true,
        username: true,
        displayName: true,
        passwordHash: true,
        isAdmin: true,
        isVerified: true,
      },
    });
    if (!user) {
      recordLoginFailure();
      return respond({ error: "invalid-credentials" }, 401);
    }
    const ok = await bcrypt.compare(rawPassword, user.passwordHash);
    if (!ok) {
      recordLoginFailure();
      return respond({ error: "invalid-credentials" }, 401);
    }
  } catch (err) {
    // authorize と同じく DB 障害は 401 扱い・失敗に数えない
    // (復旧直後に全員がロックアウトされるのを防ぐ)。
    console.error(
      "[tetris-standalone/login] auth failed (likely DB unreachable); failing login cleanly",
      err instanceof Error ? err.message : String(err),
    );
    return respond({ error: "invalid-credentials" }, 401);
  }

  // 成功したらこの IP+ユーザーの失敗カウントを戻す (authorize と同じ)。
  resetRateLimit(ipUserKey);
  recordRateLimitHit(successUserKey);
  recordRateLimitHit(successIpKey);

  // トークン発行できない設定 (NEXTAUTH_SECRET 未設定) で LoginSession 行
  // だけ残さないよう、先に確認する。
  if (!process.env.NEXTAUTH_SECRET) {
    console.error("[tetris-standalone/login] NEXTAUTH_SECRET is not set");
    return respond({ error: "failed" }, 500);
  }
  const sid = randomUUID();
  const userAgent = req.headers.get("user-agent")?.slice(0, 512) || null;
  let token: string | null;
  try {
    await prisma.loginSession.create({
      data: { id: sid, userId: user.id, userAgent },
    });
    token = await issueTetrisStandaloneToken({
      id: user.id,
      sid,
      isAdmin: user.isAdmin,
      isVerified: user.isVerified,
    });
  } catch (err) {
    console.error(
      "[tetris-standalone/login] token issue failed",
      err instanceof Error ? err.message : String(err),
    );
    return respond({ error: "failed" }, 500);
  }
  if (!token) return respond({ error: "failed" }, 500);

  return respond(
    {
      token,
      user: { id: user.id, username: user.username, displayName: user.displayName },
    },
    200,
  );
}
