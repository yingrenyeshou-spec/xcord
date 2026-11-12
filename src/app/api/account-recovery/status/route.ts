import { NextRequest, NextResponse } from "next/server";
import { getToken } from "next-auth/jwt";
import { prisma } from "@/lib/prisma";

export async function GET(req: NextRequest) {
  const token = await getToken({
    req,
    secret: process.env.NEXTAUTH_SECRET,
    secureCookie: process.env.NODE_ENV === "production",
  });

  if (!token?.id || typeof token.id !== "string") {
    return NextResponse.json({ recoverable: false });
  }

  // C4: ここは JWT の存在だけを見る事前チェック (復旧コードの有無は
  // restore 側で検証する)。LoginSession による判定は入れない。
  // ユーザー削除で LoginSession は連鎖削除されるため、この時点で
  // セッション行が残っていることは期待できない。

  const username = typeof token.name === "string" ? token.name : "";
  if (!username) return NextResponse.json({ recoverable: false });

  const existing = await prisma.user.findUnique({ where: { id: token.id }, select: { id: true, username: true } }).catch(() => null);
  if (existing) return NextResponse.json({ recoverable: false, reason: "account_exists" });

  const usernameOwner = await prisma.user.findUnique({ where: { username: username.toLowerCase() }, select: { id: true } }).catch(() => null);
  if (usernameOwner) return NextResponse.json({ recoverable: false, reason: "username_taken" });

  return NextResponse.json({
    recoverable: true,
    user: {
      id: token.id,
      username: username.toLowerCase(),
      image: typeof token.picture === "string" ? token.picture : null,
      isVerified: !!token.isVerified,
      isAdmin: !!token.isAdmin,
    },
  });
}
