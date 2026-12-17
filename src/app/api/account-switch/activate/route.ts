import { getClientIp } from "@/lib/clientIp";
import { SWITCH_TOKEN_TTL_MS } from "@/lib/switchTokenTtl";
import { NextRequest, NextResponse } from "next/server";
import { createHash, randomUUID } from "crypto";
import { encode } from "next-auth/jwt";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { isSameOriginRequest } from "@/lib/sameOrigin";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";
import { lockAccountCredential } from "@/lib/accountCredentialLock";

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
  // 2026-12-15 連続スイープ 0741 #6: DB 障害を catch で null に
  // 潰すと 401「期限切れ」になり、クライアントが有効な保存トークンを
  // 破棄してしまう (savedAccounts.ts は 401 でのみ破棄)。取得失敗は
  // 500 にしてトークンを残し、再試行できるようにする。
  let record;
  try {
    record = await prisma.accountSwitchToken.findUnique({ where: { tokenHash: hash }, include: { user: true } });
  } catch {
    return NextResponse.json({ error: "切り替えに失敗しました。もう一度お試しください" }, { status: 500 });
  }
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
  // 2026-12-13 連続スイープ 2341 #17: rotation CAS・LoginSession
  // 作成を認証情報ロック内の単一 Tx で行い、CAS 確定後にだけ
  // セッションを作る。従来は CAS 前にセッションを作っていたため、
  // 同時 activate の負け側・パスワード変更との競合で孤児セッション
  // が残った。ロック内ではトークン行を読み直す (パスワード変更で
  // 削除済みなら 401)。2026-11-29 日次 #8 の CAS 自体は維持する。
  let activated: { sid: string; user: typeof record.user };
  try {
    activated = await prisma.$transaction(async (tx) => {
      await lockAccountCredential(tx, record.userId);
      const fresh = await tx.accountSwitchToken.findUnique({
        where: { tokenHash: hash },
        include: { user: true },
      });
      if (!fresh || fresh.id !== record.id || fresh.expiresAt <= new Date()) {
        throw new Error("ACTIVATE_TOKEN_GONE");
      }
      const rotated = await tx.accountSwitchToken.updateMany({
        where: { id: fresh.id, tokenHash: hash },
        data: { tokenHash: nextHash, deviceId, lastUsedAt: new Date(), expiresAt: new Date(Date.now() + SWITCH_TOKEN_TTL_MS) },
      });
      if (rotated.count === 0) throw new Error("ACTIVATE_ROTATION_CONFLICT");
      let sid: string = randomUUID();
      if (deviceId) {
        const row = await tx.loginSession.upsert({ where: { userId_deviceId: { userId: fresh.userId, deviceId } }, update: { lastSeenAt: new Date(), userAgent }, create: { id: sid, userId: fresh.userId, deviceId, userAgent } });
        sid = row.id;
      } else {
        await tx.loginSession.create({ data: { id: sid, userId: fresh.userId, userAgent } });
      }
      return { sid, user: fresh.user };
    });
  } catch (e: any) {
    if (e?.message === "ACTIVATE_TOKEN_GONE") {
      return NextResponse.json({ error: "このアカウントのログインは期限切れです。パスワードを入力してください" }, { status: 401 });
    }
    if (e?.message === "ACTIVATE_ROTATION_CONFLICT") {
      return NextResponse.json({ error: "他のタブで切り替えが完了しました。もう一度お試しください" }, { status: 409 });
    }
    throw e;
  }
  const token = await encode({ token: { id: activated.user.id, name: activated.user.username, email: null, picture: activated.user.avatarUrl, isAdmin: activated.user.isAdmin, isVerified: activated.user.isVerified, sid: activated.sid }, secret: process.env.NEXTAUTH_SECRET as string, maxAge: MAX_AGE });
  const res = NextResponse.json({ ok: true, username: activated.user.username, switchToken: nextRaw });
  res.cookies.set(COOKIE_NAME, token, { httpOnly: true, sameSite: "lax", path: "/", secure: process.env.NODE_ENV === "production", maxAge: MAX_AGE });
  return res;
}
