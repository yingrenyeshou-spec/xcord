// サイト間ログイン引き継ぎ（移転先でも自動ログイン）の共通ロジック。
// ドメインが違うため cookie は共有できない（onrender.com はパブリック
// サフィックス）。代わりに、ログイン済みサイトが60秒・1回限りの署名付き
// トークンを発行し、移動先が検証してセッションを発行する。
// 使い捨ては共有DBの SiteTransferToken.usedAt で管理するので、
// サーバー再起動後も再利用できない。
// 署名鍵は既存の INTERNAL_API_SECRET（無ければ NEXTAUTH_SECRET）を流用し、
// 新しい環境変数は要求しない。両サイトで同じ値であることが前提
// （移行時に環境変数をコピーしているため通常は一致する）。
import { createHmac, createHash, randomUUID, timingSafeEqual } from "crypto";

export const SITE_TRANSFER_TTL_MS = 60_000;

export interface SiteTransferPayload {
  uid: string;
  jti: string;
  exp: number; // epoch ms
  aud: string; // 移動先ホスト
  iss: string; // 発行元ホスト
}

export function siteTransferSecret(): string | null {
  const s = process.env.INTERNAL_API_SECRET || process.env.NEXTAUTH_SECRET || "";
  return s.length >= 16 ? s : null;
}

function sign(body: string, secret: string): string {
  return createHmac("sha256", secret).update(`site-transfer:v1:${body}`).digest("base64url");
}

export function issueSiteTransferToken(
  uid: string,
  issHost: string,
  audHost: string,
  secret: string,
  now = Date.now()
): { token: string; payload: SiteTransferPayload } {
  const payload: SiteTransferPayload = {
    uid,
    jti: randomUUID(),
    exp: now + SITE_TRANSFER_TTL_MS,
    aud: audHost.toLowerCase(),
    iss: issHost.toLowerCase(),
  };
  const body = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  return { token: `v1.${body}.${sign(body, secret)}`, payload };
}

export type SiteTransferVerify =
  | { ok: true; payload: SiteTransferPayload }
  | { ok: false; reason: "malformed" | "bad-signature" | "expired" | "wrong-audience" };

export function verifySiteTransferToken(
  token: string,
  currentHost: string,
  secret: string,
  now = Date.now()
): SiteTransferVerify {
  const parts = token.split(".");
  if (parts.length !== 3 || parts[0] !== "v1" || !parts[1] || !parts[2]) {
    return { ok: false, reason: "malformed" };
  }
  const expected = Buffer.from(sign(parts[1], secret), "utf8");
  const given = Buffer.from(parts[2], "utf8");
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) {
    return { ok: false, reason: "bad-signature" };
  }
  let payload: SiteTransferPayload;
  try {
    payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
  } catch {
    return { ok: false, reason: "malformed" };
  }
  if (
    !payload ||
    typeof payload.uid !== "string" ||
    typeof payload.jti !== "string" ||
    typeof payload.exp !== "number" ||
    typeof payload.aud !== "string" ||
    typeof payload.iss !== "string"
  ) {
    return { ok: false, reason: "malformed" };
  }
  if (payload.exp <= now) return { ok: false, reason: "expired" };
  const host = currentHost.split(":")[0].toLowerCase();
  if (payload.aud !== host || payload.iss === host) {
    return { ok: false, reason: "wrong-audience" };
  }
  return { ok: true, payload };
}

export function siteTransferTokenHash(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

// 発行時と受付時で同じブラウザかを見るための束縛ハッシュ（生値は保存しない）。
export function siteTransferClientHash(ip: string, userAgent: string): string {
  return createHash("sha256").update(`${ip}\n${userAgent.slice(0, 300)}`).digest("hex");
}

// 移動後に開くパスは同一オリジンの相対パスのみ許可（オープンリダイレクト防止）。
export function safeSiteTransferNext(raw: string | null | undefined): string {
  if (!raw) return "/";
  try {
    const decoded = decodeURIComponent(raw);
    if (!decoded.startsWith("/") || decoded.startsWith("//") || decoded.includes("\\")) return "/";
    if (/[\u0000-\u001F\u007F]/.test(decoded)) return "/";
    return decoded.slice(0, 512);
  } catch {
    return "/";
  }
}
