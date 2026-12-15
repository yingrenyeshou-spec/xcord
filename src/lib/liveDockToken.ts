import crypto from "node:crypto";

// OBSカスタムブラウザドック用チャットURLの読み取り専用トークン。
// OBS側でログインし直さなくて済むよう、配信者だけが発行できる
// 署名付き・期限付きトークンをURLに載せる。できるのは対象配信の
// チャット／状態の読み取りだけで、送信や配信操作はできない。
// 再発行時は LiveStream.dockTokenVersion を進めるため、古いURLは
// 署名が正しくてもバージョン不一致で無効になる。

export const LIVE_DOCK_TOKEN_TTL_MS = 12 * 60 * 60 * 1000;
export const LIVE_DOCK_ENDED_GRACE_MS = 60 * 60 * 1000;

export type LiveDockTokenPayload = {
  v: 1;
  scope: "live-dock-read";
  streamId: string;
  creatorId: string;
  version: number;
  iat: number;
  exp: number;
};

function dockSecret(explicit?: string): string | null {
  const secret = explicit ?? process.env.NEXTAUTH_SECRET;
  return secret && secret.length >= 16 ? secret : null;
}

function sign(encodedPayload: string, secret: string): string {
  return crypto
    .createHmac("sha256", secret)
    .update(`xcord-live-dock-v1\n${encodedPayload}`)
    .digest("base64url");
}

export function createLiveDockToken(params: {
  streamId: string;
  creatorId: string;
  version: number;
  now?: number;
  secret?: string;
}): { token: string; expiresAt: string } | null {
  const secret = dockSecret(params.secret);
  if (!secret || !params.streamId || !params.creatorId) return null;
  if (!Number.isInteger(params.version) || params.version < 0) return null;
  const iat = params.now ?? Date.now();
  const exp = iat + LIVE_DOCK_TOKEN_TTL_MS;
  const payload: LiveDockTokenPayload = {
    v: 1,
    scope: "live-dock-read",
    streamId: params.streamId,
    creatorId: params.creatorId,
    version: params.version,
    iat,
    exp,
  };
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  return {
    token: `${encoded}.${sign(encoded, secret)}`,
    expiresAt: new Date(exp).toISOString(),
  };
}

export function verifyLiveDockToken(
  token: string | null | undefined,
  params: { now?: number; secret?: string } = {}
): LiveDockTokenPayload | null {
  const secret = dockSecret(params.secret);
  if (!secret || !token || token.length > 2048) return null;
  const dot = token.lastIndexOf(".");
  if (dot <= 0 || dot === token.length - 1) return null;
  const encoded = token.slice(0, dot);
  const signature = token.slice(dot + 1);
  const expected = sign(encoded, secret);
  const actualBuf = Buffer.from(signature);
  const expectedBuf = Buffer.from(expected);
  if (actualBuf.length !== expectedBuf.length) return null;
  if (!crypto.timingSafeEqual(actualBuf, expectedBuf)) return null;

  let payload: Partial<LiveDockTokenPayload>;
  try {
    payload = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  const now = params.now ?? Date.now();
  if (
    payload.v !== 1 ||
    payload.scope !== "live-dock-read" ||
    typeof payload.streamId !== "string" ||
    !payload.streamId ||
    payload.streamId.length > 128 ||
    typeof payload.creatorId !== "string" ||
    !payload.creatorId ||
    payload.creatorId.length > 128 ||
    !Number.isInteger(payload.version) ||
    (payload.version as number) < 0 ||
    typeof payload.iat !== "number" ||
    typeof payload.exp !== "number" ||
    !Number.isFinite(payload.iat) ||
    !Number.isFinite(payload.exp) ||
    payload.iat > now + 60_000 ||
    payload.exp <= now ||
    payload.exp - payload.iat > LIVE_DOCK_TOKEN_TTL_MS
  ) {
    return null;
  }
  return payload as LiveDockTokenPayload;
}
