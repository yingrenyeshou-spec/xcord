import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";

// クッキー名は auth.ts の cookies.sessionToken.name と揃える(本番は __Secure- 接頭辞)
const COOKIE_NAME = `${process.env.NODE_ENV === "production" ? "__Secure-" : ""}next-auth.session-token`;

// ログイン中のユーザーが「今のセッション」をこの端末にキャッシュして、
// 後でパスワード無しで同じアカウントに戻れるようにするためのトークン取得API。
export async function GET() {
  const session = await getServerSession(authOptions);
  if (!session?.user) {
    return NextResponse.json({ error: "未認証" }, { status: 401 });
  }
  const token = (await cookies()).get(COOKIE_NAME)?.value;
  if (!token) {
    return NextResponse.json({ error: "セッションが見つかりません" }, { status: 401 });
  }
  return NextResponse.json({
    token,
    username: (session.user as any).name || null,
  });
}
