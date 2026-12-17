import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { lockAccountCredential } from "@/lib/accountCredentialLock";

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
  // 2026-12-17 日次 #15: sid 無し旧 JWT では現在端末かどうか判定
  // できないため、一括削除側と同じく 400 にする (素通りすると
  // 自端末を消して即ログアウト＋Push 巻き添えになる)。
  if (!currentSid) {
    return NextResponse.json({ error: "現在のセッションを確認できません。再ログインしてください" }, { status: 400 });
  }
  if (params.id === currentSid) {
    return NextResponse.json({ error: "現在のセッションは削除できません" }, { status: 400 });
  }

  // 2026-12-13 連続スイープ 2341 #11: セッション削除と切替
  // トークン失効を認証情報ロック内の単一 Tx で行う。削除は
  // 条件付き deleteMany にし、並行削除で P2025 500 にしない
  // (0 件なら 404。UI は 404 を成功扱いする)。トークン失効の
  // 失敗は握りつぶさず Tx ごと失敗させる (ok:true で返さない)。
  // deviceId が無い行は端末を特定できないためトークンは残す。
  // LoginSession は [userId, deviceId] で unique のため、現端末の
  // 行とは deviceId が異なり、現端末のトークンは消えない。
  let tokensRevoked = 0;
  let pushSubscriptionsRemoved = 0;
  const deletedCount = await prisma.$transaction(async (tx) => {
    await lockAccountCredential(tx, session.user.id);
    const fresh = await tx.loginSession.findUnique({
      where: { id: params.id },
      select: { userId: true, deviceId: true },
    });
    if (!fresh || fresh.userId !== session.user.id) return 0;
    const deleted = await tx.loginSession.deleteMany({
      where: { id: params.id, userId: session.user.id },
    });
    if (deleted.count === 0) return 0;
    if (fresh.deviceId) {
      const r = await tx.accountSwitchToken.deleteMany({
        where: { userId: session.user.id, deviceId: fresh.deviceId },
      });
      tokensRevoked = r.count;
    }
    // 2026-12-14 連続スイープ 2341 #1: その端末のプッシュ購読も同じ
    // Tx で消す。deviceId null の既存行は端末を特定できないため
    // 安全側で一緒に消す (現端末分は再登録で deviceId 付きになる)。
    const push = await tx.pushSubscription.deleteMany({
      where: {
        userId: session.user.id,
        OR: [
          ...(fresh.deviceId ? [{ deviceId: fresh.deviceId }] : []),
          { deviceId: null },
        ],
      },
    });
    pushSubscriptionsRemoved = push.count;
    return deleted.count;
  });
  if (deletedCount === 0) {
    return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  }
  return NextResponse.json({ ok: true, tokensRevoked, pushSubscriptionsRemoved });
}
