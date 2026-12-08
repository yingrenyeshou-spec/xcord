import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";

export async function DELETE(_: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-11-26 日次 #18: 端末ログアウトにも軽いレート制限を付ける
  // （ユーザー単位 1分に10回まで）。
  if (isRateLimited(`session-logout:${session.user.id}`, 10, 60_000)) {
    return NextResponse.json({ error: "ログアウトの回数が多すぎます。少し待ってください" }, { status: 429 });
  }

  const target = await prisma.loginSession.findUnique({ where: { id: params.id } });
  if (!target || target.userId !== session.user.id) {
    return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  }
  // 2026-12-07 連続スイープ 2341 #9: 現在のセッションは消せない。
  // UI は現在端末のログアウトボタンを出さないが、API 側にガードが無く
  // 直接叩くと自分の JWT が次回 401 になり即ログアウトした。
  const currentSid = (session.user as any).sid as string | undefined;
  if (currentSid && params.id === currentSid) {
    return NextResponse.json({ error: "現在のセッションは削除できません" }, { status: 400 });
  }

  await prisma.loginSession.delete({ where: { id: params.id } });
  return NextResponse.json({ ok: true });
}
