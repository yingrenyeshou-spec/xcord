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
  // 2026-12-10 連続スイープ 1541 #3: その端末のアカウント切替トークンも
  // 一緒に削除する (auth/logout と同形。削除した LoginSession の deviceId
  // を使う)。従来は LoginSession 行だけを消し、切替トークンが残っていた
  // ため、ログアウトした端末から保存アカウントをタップすればパスワード
  // なしで復帰できた。deviceId が無い行は端末を特定できないため残す。
  // LoginSession は [userId, deviceId] で unique のため、現端末の行とは
  // deviceId が異なり、現端末のトークンは消えない。
  let tokensRevoked = 0;
  if (target.deviceId) {
    const r = await prisma.accountSwitchToken
      .deleteMany({ where: { userId: session.user.id, deviceId: target.deviceId } })
      .catch(() => ({ count: 0 }));
    tokensRevoked = r.count;
  }
  return NextResponse.json({ ok: true, tokensRevoked });
}
