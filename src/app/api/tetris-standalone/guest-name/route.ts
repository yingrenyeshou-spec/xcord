import { NextResponse } from "next/server";
import { checkGuestName } from "@/lib/guestName";
import { getClientIp } from "@/lib/clientIp";
import { isRateLimited } from "@/lib/rateLimit";
import { isJsonBodyTooLargeError, parseJsonBody } from "@/lib/safeJson";
import {
  corsPreflightResponse,
  withCors,
} from "@/lib/tetrisStandaloneAuth";

// テトリス独立サイトのゲスト名・重複チェック (2026-12-15)。
// POST { name, guestId } → { ok, name, reason? }
// ゲスト名は重複禁止: 既存ユーザーの username / displayName、予約語、
// 接続中 (＋切断後30分) の他のゲスト名とは重なれない。ここは事前
// チェックのみで予約はしない (予約はソケット接続時に server.js が
// 原子的に行う)。未ログインで叩けるため IP 単位で間引く。

const CORS_METHODS = "POST, OPTIONS";
const GUEST_ID_PATTERN = /^[A-Za-z0-9_-]{16,64}$/;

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

  if (isRateLimited(`guest-name:${getClientIp(req.headers)}`, 60, 60_000)) {
    return respond({ ok: false, reason: "rate-limited" }, 429);
  }

  let body: unknown;
  try {
    body = await parseJsonBody(req);
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) {
      return respond({ ok: false, reason: "payload-too-large" }, 413);
    }
    throw e;
  }
  const rawName =
    body && typeof body === "object" ? (body as { name?: unknown }).name : undefined;
  const rawGuestId =
    body && typeof body === "object"
      ? (body as { guestId?: unknown }).guestId
      : undefined;
  const guestId =
    typeof rawGuestId === "string" && GUEST_ID_PATTERN.test(rawGuestId)
      ? rawGuestId
      : "";

  try {
    const result = await checkGuestName(rawName, guestId);
    return respond(result, 200);
  } catch (err) {
    console.error(
      "[tetris-standalone/guest-name] check failed",
      err instanceof Error ? err.message : String(err),
    );
    return respond({ ok: false, reason: "check-failed" }, 503);
  }
}
