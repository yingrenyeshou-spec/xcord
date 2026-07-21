import { NextRequest, NextResponse } from "next/server";
import { decode } from "next-auth/jwt";
import { prisma } from "@/lib/prisma";

const COOKIE_NAME = `${process.env.NODE_ENV === "production" ? "__Secure-" : ""}next-auth.session-token`;
const MAX_AGE = 60 * 60 * 24 * 30; // auth.ts の session.maxAge と揃える

// この端末にキャッシュされた「以前ログインしたときの署名済みセッション」を検証し、
// 有効ならそのままアクティブなセッションクッキーとして差し替える(=パスワード再入力なしで切替)。
// secret を持たない限りトークンは偽造できず、さらにログインセッションが
// サーバー側でまだ有効か(ログアウトされていないか)も突き合わせて確認する。
export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  const token = body?.token;
  if (!token || typeof token !== "string") {
    return NextResponse.json({ error: "トークンが必要です" }, { status: 400 });
  }

  let payload: any = null;
  try {
    payload = await decode({ token, secret: process.env.NEXTAUTH_SECRET as string });
  } catch {
    payload = null;
  }

  if (!payload?.id) {
    return NextResponse.json({ error: "このアカウントのログインは期限切れです。パスワードを入力してください" }, { status: 401 });
  }

  if (payload.sid) {
    const stillValid = await prisma.loginSession.findUnique({ where: { id: payload.sid } }).catch(() => null);
    if (!stillValid) {
      return NextResponse.json({ error: "このアカウントのログインは期限切れです。パスワードを入力してください" }, { status: 401 });
    }
  }

  const res = NextResponse.json({ ok: true, username: payload.name || null });
  res.cookies.set(COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    secure: process.env.NODE_ENV === "production",
    maxAge: MAX_AGE,
  });
  return res;
}
