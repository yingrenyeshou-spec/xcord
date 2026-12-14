// C4: アカウント復旧コードの発行。ログイン中に一度だけ表示する使い捨て
// コード (7 日有効・1 回限り) を作る。発行には有効なログインセッションが
// 必要 (getServerSession が LoginSession の有効性を確認する) ため、
// 失効済みセッションから新しいコードは発行できない。平文のコードは
// このレスポンスでのみ返し、DB には SHA-256 ハッシュだけを保存する。
// 復旧時に POST /api/account-recovery/restore へ JWT と一緒に送る。
import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import crypto from "node:crypto";
import { checkRateLimited } from "@/lib/rateLimitRedis";
import bcrypt from "bcryptjs";
import { isRateLimited } from "@/lib/rateLimit";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";
import { isSameOriginRequest } from "@/lib/sameOrigin";
import { lockAccountCredential } from "@/lib/accountCredentialLock";

const CODE_TTL_MS = 7 * 24 * 60 * 60_000;

// 2026-11-28 0141 連続スイープ #2: ミドルウェアは /api/account-recovery を
// CSRF チェックより前に素通りさせるため、ここで自オリジン確認を行う
// (account-switch の3ルートと同じパターン。Origin・Referer が無い
// サーバー間呼び出しは通す)。
export async function POST(req: NextRequest) {
  if (!isSameOriginRequest(req)) {
    return NextResponse.json({ error: "オリジンが一致しません" }, { status: 403 });
  }
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });

  if (await checkRateLimited(`recovery-code:user:${session.user.id}`, 3, 60 * 60_000)) {
    return NextResponse.json({ error: "発行回数が多すぎます。しばらくしてからお試しください" }, { status: 429 });
  }

  // 2026-12-12 連続スイープ 2341 #5: 発行時に現在パスワードの再認証を
  // 必須にする (PATCH /api/me のパスワード変更・改名と同じ方式・同じ
  // 5回/時の再認証バケット)。従来はセッションのみで発行でき、盗んだ
  // セッションで発行したコードがパスワード変更後も残った。
  // 設定画面 (settings/page.tsx RecoveryCodeCard) はパスワード入力欄から
  // currentPassword を送る。
  let body: any;
  try {
    body = (await parseJsonBody(req)) ?? {};
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  if (typeof body.currentPassword !== "string" || !body.currentPassword) {
    return NextResponse.json({ error: "現在のパスワードが必要です" }, { status: 400 });
  }
  if (isRateLimited(`password-change:${session.user.id}`, 5, 60 * 60_000)) {
    return NextResponse.json({ error: "試行回数が多すぎます。しばらくしてからお試しください" }, { status: 429 });
  }
  const user = await prisma.user.findUnique({
    where: { id: session.user.id },
    select: { id: true, username: true, passwordHash: true },
  });
  if (!user) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  const ok = await bcrypt.compare(body.currentPassword, user.passwordHash);
  if (!ok) return NextResponse.json({ error: "現在のパスワードが違います" }, { status: 400 });

  // 既存の未使用コードは無効化してから新しいものを発行する (有効なコードは常に 1 本)。
  // 2026-12-13 連続スイープ 1541 #49: 削除→作成をユーザー単位ロック
  // 内の単一 Tx で行う。従来は非原子的で、並走発行で有効なコードが
  // 2 本並行しえた (削除失敗も握りつぶしていた)。
  const code = crypto.randomBytes(24).toString("base64url");
  const tokenHash = crypto.createHash("sha256").update(code).digest("hex");
  const expiresAt = new Date(Date.now() + CODE_TTL_MS);
  // 2026-12-13 連続スイープ 2341 #2: パスワード変更と同じ認証情報
  // ロックを取り、ロック内で「再認証した時点の passwordHash」と
  // 現在値の一致を再確認する。従来は照合後にパスワード変更が
  // コミットしても発行が走り、失効をすり抜けたコードが残った。
  try {
    await prisma.$transaction(async (tx) => {
      await lockAccountCredential(tx, user.id);
      const fresh = await tx.user.findUnique({
        where: { id: user.id },
        select: { username: true, passwordHash: true },
      });
      if (!fresh || fresh.passwordHash !== user.passwordHash) {
        throw new Error("RECOVERY_TOKEN_PASSWORD_CHANGED");
      }
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"recovery-token:" + user.id}))`;
      await tx.accountRecoveryToken.deleteMany({ where: { userId: user.id, usedAt: null } });
      await tx.accountRecoveryToken.create({
        data: { userId: user.id, username: fresh.username, tokenHash, expiresAt },
      });
    });
  } catch (e: any) {
    if (e?.message === "RECOVERY_TOKEN_PASSWORD_CHANGED") {
      return NextResponse.json({ error: "パスワードが変更されました。再度お試しください" }, { status: 409 });
    }
    throw e;
  }

  return NextResponse.json({ recoveryCode: code, expiresAt: expiresAt.toISOString() });
}
