// /games の合言葉ゲート。合言葉はサーバー側の環境変数 GAMES_PASSCODE。
// 成功したら NEXTAUTH_SECRET の HMAC を入れた httpOnly クッキーを発行する
// （平文の合言葉はクッキーに入れない）。
import { NextRequest, NextResponse } from "next/server";
import { secretsEqual } from "@/lib/internalAuth";
import { isRateLimited } from "@/lib/rateLimit";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";
import {
  GAMES_GATE_COOKIE,
  GAMES_GATE_MAX_AGE,
  gamesGateCookieValue,
  isGamesGateCookieValid,
  isGamesPasscodeConfigured,
} from "@/lib/gamesGate";

export async function GET(req: NextRequest) {
  const configured = isGamesPasscodeConfigured();
  // 合言葉が未設定ならゲートは開いたまま（誰でも入れる）。
  const ok = !configured || isGamesGateCookieValid(req.cookies.get(GAMES_GATE_COOKIE)?.value);
  return NextResponse.json({ ok, configured });
}

export async function POST(req: NextRequest) {
  // 合言葉の総当たり防止 (IP 単位・1分に10回まで)。
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
  if (isRateLimited(`games-gate:${ip}`, 10, 60_000)) {
    return NextResponse.json({ error: "試行回数が多すぎます。しばらくしてからお試しください" }, { status: 429 });
  }
  if (!isGamesPasscodeConfigured()) {
    return NextResponse.json({ error: "合言葉が未設定です" }, { status: 503 });
  }
  let body: any;
  try {
    body = await parseJsonBody(req);
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  const passcode = typeof body?.passcode === "string" ? body.passcode : "";
  if (!secretsEqual(passcode, process.env.GAMES_PASSCODE)) {
    return NextResponse.json({ error: "合言葉が違います" }, { status: 401 });
  }
  const cookieValue = gamesGateCookieValue();
  if (!cookieValue) {
    return NextResponse.json({ error: "合言葉が未設定です" }, { status: 503 });
  }
  const res = NextResponse.json({ ok: true });
  res.cookies.set(GAMES_GATE_COOKIE, cookieValue, {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    secure: process.env.NODE_ENV === "production",
    maxAge: GAMES_GATE_MAX_AGE,
  });
  return res;
}
