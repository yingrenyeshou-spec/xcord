// テトリス独立サイト (別ドメインのフロントのみ) からの接続を受けるための
// 共通ヘルパー (2026-12-15)。
//
// 独立サイトは xcord のセッション Cookie を持てないため、
// POST /api/tetris-standalone/login で発行した短命トークン (7日) を
// Authorization: Bearer で送る。トークンは通常のセッション JWT と同じ
// next-auth/jwt の encode (NEXTAUTH_SECRET) で、LoginSession 行 (sid) と
// 紐づく。ログアウト等で LoginSession 行が消えれば Bearer も失効する。
//
// CORS は独立サイトの固定 Origin と、環境変数 CORS_ALLOWED_ORIGINS
// (カンマ区切り) に載っている Origin だけを許可する。独立サイトは
// 本番ドメインが確定しているため、環境変数の追加待ちでログインが
// Failed to fetch にならないようコード側にも固定で持つ。
// server.js の Socket.IO CORS も同じ固定 Origin を許可する。
// リスト外の Origin には CORS ヘッダを一切付けない (ブラウザが読めなく
// なるだけで、リクエスト自体は従来どおり処理する)。

import { getServerSession } from "next-auth";
import { decode, encode } from "next-auth/jwt";
import { authOptions } from "./auth";
import { prisma } from "./prisma";

/** 独立サイト向けトークンの有効期間 (7日)。通常セッション (30日) より短い。 */
export const TETRIS_STANDALONE_TOKEN_MAX_AGE_SEC = 7 * 24 * 60 * 60;

function normalizeOrigin(origin: string): string {
  return origin.trim().replace(/\/+$/, "");
}

/** コード側で常に許可する独立サイトの Origin (これ以外は環境変数次第)。 */
export const TETRIS_STANDALONE_ORIGIN = "https://tetris-standalone.onrender.com";
// 移行先 (2026-12-18)。旧 Origin も残す (両サイト並行稼働のため)。
// middleware.ts / server.js の Socket CORS と同じリストに揃えること。
export const TETRIS_STANDALONE_ORIGINS = [
  TETRIS_STANDALONE_ORIGIN,
  "https://tetris-standalone-s71a.onrender.com",
];

/** 固定 Origin + CORS_ALLOWED_ORIGINS を返す (環境変数は毎回読む)。 */
export function corsAllowedOrigins(): string[] {
  const fromEnv = (process.env.CORS_ALLOWED_ORIGINS || "")
    .split(",")
    .map(normalizeOrigin)
    .filter(Boolean);
  return Array.from(new Set([...TETRIS_STANDALONE_ORIGINS, ...fromEnv]));
}

/** Origin が許可リストにあるか。"*" は許可扱いにしない (明示リストのみ)。 */
export function isCorsOriginAllowed(origin: string | null | undefined): boolean {
  if (!origin) return false;
  return corsAllowedOrigins().includes(normalizeOrigin(origin));
}

type OriginSource = Request | string | null | undefined;

function originOf(source: OriginSource): string | null {
  if (!source) return null;
  if (typeof source === "string") return source;
  return source.headers.get("origin");
}

/**
 * CORS ヘッダを生成する。許可リスト外の Origin では空オブジェクト
 * (ヘッダなし)。Bearer 認証のため Allow-Credentials は付けない
 * (Cookie を跨オリジンで送らせる必要がない)。
 */
export function corsHeaders(
  source: OriginSource,
  methods = "GET, POST, OPTIONS",
): Record<string, string> {
  const origin = originOf(source);
  if (!origin || !isCorsOriginAllowed(origin)) return {};
  return {
    "Access-Control-Allow-Origin": normalizeOrigin(origin),
    "Access-Control-Allow-Methods": methods,
    "Access-Control-Allow-Headers": "Authorization, Content-Type, X-Tetris-Guest-Id",
    "Access-Control-Max-Age": "600",
    Vary: "Origin",
  };
}

/** レスポンスへ CORS ヘッダを付けて返す (許可リスト外なら何もしない)。 */
export function withCors<T extends Response>(
  response: T,
  source: OriginSource,
  methods = "GET, POST, OPTIONS",
): T {
  for (const [key, value] of Object.entries(corsHeaders(source, methods))) {
    if (key === "Vary") {
      const existing = response.headers.get("Vary");
      if (!existing) response.headers.set("Vary", value);
      else if (!existing.split(",").map((v) => v.trim()).includes("Origin")) {
        response.headers.set("Vary", `${existing}, Origin`);
      }
    } else {
      response.headers.set(key, value);
    }
  }
  return response;
}

/** OPTIONS プリフライトへの応答。許可リスト外でも 204 (ヘッダなし)。 */
export function corsPreflightResponse(
  req: Request,
  methods = "GET, POST, OPTIONS",
): Response {
  return new Response(null, { status: 204, headers: corsHeaders(req, methods) });
}

/**
 * 独立サイト向け短命トークンを発行する。LoginSession 行の作成は
 * 呼び出し側 (login route) が済ませてから sid を渡すこと。
 * NEXTAUTH_SECRET 未設定なら null。
 */
export async function issueTetrisStandaloneToken(params: {
  id: string;
  sid: string;
  isAdmin: boolean;
  isVerified: boolean;
}): Promise<string | null> {
  const secret = process.env.NEXTAUTH_SECRET;
  if (!secret) return null;
  const exp = Math.floor(Date.now() / 1000) + TETRIS_STANDALONE_TOKEN_MAX_AGE_SEC;
  return encode({
    token: {
      id: params.id,
      sid: params.sid,
      isAdmin: params.isAdmin,
      isVerified: params.isVerified,
      exp,
    },
    secret,
    maxAge: TETRIS_STANDALONE_TOKEN_MAX_AGE_SEC,
  });
}

/**
 * Authorization: Bearer トークンを検証して userId を返す。無効なら null。
 * 検証内容: next-auth/jwt decode (署名・exp。decode 自体も exp を見るが、
 * 明示的にも確認する) → sid 必須で LoginSession 行が存在し、その
 * userId がトークンの id と一致すること → ユーザーが存在すること。
 * DB 障害時は fail-closed で null (ソケット認証 io.use と同じ判定。
 * Cookie 経路の session コールバックは fail-open だが、Bearer は
 * 新規経路のため失効確認できないトークンを通さない)。
 */
export async function verifyBearerToken(req: Request): Promise<string | null> {
  const header = req.headers.get("authorization") || "";
  const match = /^Bearer[ \t]+([^ \t]+)$/i.exec(header.trim());
  if (!match) return null;
  const rawToken = match[1];
  if (!rawToken || rawToken.length > 8192) return null;
  const secret = process.env.NEXTAUTH_SECRET;
  if (!secret) return null;
  let payload: Record<string, unknown> | null;
  try {
    payload = await decode({ token: rawToken, secret });
  } catch {
    return null;
  }
  if (!payload) return null;
  const userId = typeof payload.id === "string" && payload.id ? payload.id : null;
  const sid = typeof payload.sid === "string" && payload.sid ? payload.sid : null;
  const exp = typeof payload.exp === "number" ? payload.exp : 0;
  if (!userId || !sid || !exp || exp * 1000 <= Date.now()) return null;
  try {
    const [sessionRow, user] = await Promise.all([
      prisma.loginSession.findUnique({ where: { id: sid }, select: { userId: true } }),
      prisma.user.findUnique({ where: { id: userId }, select: { id: true } }),
    ]);
    if (!sessionRow || sessionRow.userId !== userId || !user) return null;
  } catch {
    return null;
  }
  return userId;
}

/**
 * セッション Cookie → Bearer の順で userId を解決する。
 * 既存の Cookie 認証の挙動は不変 (Cookie があればそちらを優先し、
 * Bearer は見ない)。どちらも無効なら null。
 */
export async function resolveUserId(req: Request): Promise<string | null> {
  const session = await getServerSession(authOptions).catch(() => null);
  const sessionUserId = (session?.user as { id?: unknown } | undefined)?.id;
  if (typeof sessionUserId === "string" && sessionUserId) return sessionUserId;
  return verifyBearerToken(req);
}
