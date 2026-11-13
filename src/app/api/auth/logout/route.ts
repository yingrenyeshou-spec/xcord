import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

// POST /api/auth/logout — 現在のセッション (LoginSession 行) を無効化する。
// JWT 自体はクライアントの Cookie 削除だけでは失効せず、maxAge (30日) まで
// ベアラートークンとして使えてしまう。サーバー側の LoginSession 行を消すと、
// セッションコールバックがその sid を無効と判定するため、盗まれたトークンで
// API を呼び続けられなくなる。AccountSwitcher のログアウト時に signOut() の
// 直前に呼ぶこと。失敗してもログアウト自体は止めない (クライアント側で握りつぶす)。
export async function POST() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ ok: true });
  const sid = (session.user as any).sid as string | undefined;
  if (sid) {
    // deleteMany で冪等に (既に消えていてもエラーにしない)。他人の行は消さない。
    await prisma.loginSession.deleteMany({ where: { id: sid, userId: session.user.id } }).catch(() => {});
  }
  return NextResponse.json({ ok: true });
}
