import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { createHmac } from "node:crypto";
import { authOptions } from "@/lib/auth";
import { isRateLimited } from "@/lib/rateLimit";

// WebRTC ICE サーバー構成の発行 (2026-12-13 連続スイープ)。
// 従来は NEXT_PUBLIC_TURN_* で TURN 認証情報がクライアントバンドルに
// 埋め込まれ未ログインでも読めたため、認証必須 API へ移した。
// サーバー側 env:
//   TURN_URL            例: turn:turn.example.com:3478?transport=udp
//   TURN_USERNAME / TURN_CREDENTIAL   静的クレデンシャル
//   TURN_SHARED_SECRET  設定時は coturn REST 方式の短命クレデンシャル
//                       (username = "<有効期限unix>:<userId>"、
//                        credential = base64(HMAC-SHA1(secret, username)))
//                       を発行する。こちらが推奨。
// 移行互換: TURN_* が未設定なら旧 NEXT_PUBLIC_TURN_* をサーバー側で読む
// (クライアントコードからは参照を消したためバンドルには入らない。
//  Render の env を TURN_* へ改名したら旧変数は削除してよい)。
const TURN_CREDENTIAL_TTL_SEC = 60 * 60;

export async function GET() {
  const session = await getServerSession(authOptions);
  const userId = session?.user?.id;
  if (!userId) return NextResponse.json({ error: "未認証" }, { status: 401 });
  if (isRateLimited(`ice-servers:${userId}`, 60, 60_000)) {
    return NextResponse.json({ error: "リクエストが多すぎます" }, { status: 429 });
  }

  const iceServers: RTCIceServer[] = [
    { urls: "stun:stun.l.google.com:19302" },
    { urls: "stun:stun1.l.google.com:19302" },
  ];

  const turnUrl = (process.env.TURN_URL || process.env.NEXT_PUBLIC_TURN_URL || "").trim();
  if (turnUrl) {
    const sharedSecret = (process.env.TURN_SHARED_SECRET || "").trim();
    if (sharedSecret) {
      const expiry = Math.floor(Date.now() / 1000) + TURN_CREDENTIAL_TTL_SEC;
      const username = `${expiry}:${userId}`;
      const credential = createHmac("sha1", sharedSecret).update(username).digest("base64");
      iceServers.push({ urls: turnUrl, username, credential });
    } else {
      const username = (process.env.TURN_USERNAME || process.env.NEXT_PUBLIC_TURN_USERNAME || "").trim();
      const credential = (process.env.TURN_CREDENTIAL || process.env.NEXT_PUBLIC_TURN_CREDENTIAL || "").trim();
      iceServers.push({
        urls: turnUrl,
        username: username || undefined,
        credential: credential || undefined,
      });
    }
  }

  return NextResponse.json(
    { iceServers },
    { headers: { "Cache-Control": "private, no-store" } },
  );
}
