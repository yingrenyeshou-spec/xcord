import { NextRequest, NextResponse } from "next/server";
import { getToken } from "next-auth/jwt";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";

export async function GET(req: NextRequest) {
  const token = await getToken({
    req,
    secret: process.env.NEXTAUTH_SECRET,
    secureCookie: process.env.NODE_ENV === "production",
  });

  if (!token?.id || typeof token.id !== "string") {
    return NextResponse.json({ recoverable: false });
  }
  // 2026-12-06 連続スイープ 0741 #11: 他の読み取り系と同じユーザー単位
  // 30回/分のバケットを付ける (セッションではなく JWT のユーザー ID で key を切る)。
  if (isRateLimited(`account-recovery-status:${token.id}`, 30, 60_000)) {
    return NextResponse.json({ error: "取得回数が多すぎます。少し待ってください" }, { status: 429 });
  }

  // C4: ここは JWT の存在だけを見る事前チェック (復旧コードの有無は
  // restore 側で検証する)。LoginSession による判定は入れない。
  // ユーザー削除で LoginSession は連鎖削除されるため、この時点で
  // セッション行が残っていることは期待できない。

  const username = typeof token.name === "string" ? token.name : "";
  if (!username) return NextResponse.json({ recoverable: false });

  // 2026-11-22 0941 #1 (07:41 設定 #1): JWT の token.name は改名後に陳腐化
  // するため、未使用の復旧コード行の username (改名時に更新される) があれ
  // ばそちらを正とする。restore 側も同じ値で復旧する。
  const recoveryToken = await prisma.accountRecoveryToken
    .findFirst({
      where: { userId: token.id, usedAt: null, expiresAt: { gt: new Date() } },
      select: { username: true },
    })
    .catch(() => null);
  const effectiveUsername = (recoveryToken?.username || username).trim().toLowerCase();

  const existing = await prisma.user.findUnique({ where: { id: token.id }, select: { id: true, username: true } }).catch(() => null);
  if (existing) return NextResponse.json({ recoverable: false, reason: "account_exists" });

  const usernameOwner = await prisma.user.findUnique({ where: { username: effectiveUsername }, select: { id: true } }).catch(() => null);
  if (usernameOwner) return NextResponse.json({ recoverable: false, reason: "username_taken" });

  return NextResponse.json({
    recoverable: true,
    user: {
      id: token.id,
      username: effectiveUsername,
      image: typeof token.picture === "string" ? token.picture : null,
      isVerified: !!token.isVerified,
      isAdmin: !!token.isAdmin,
    },
  });
}
