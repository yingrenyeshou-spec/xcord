import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAdminSession } from "@/lib/requireAdmin";
import { isRateLimited } from "@/lib/rateLimit";
import { isSameOriginRequest } from "@/lib/sameOrigin";

// 管理者: バグ報告・要望・問い合わせチケットを対応済みにする。
// パスワードリセット用の /api/support/[id]/resolve とは別経路で、
// パスワード入力は不要 (新パスワードを要求しない)。
export async function POST(req: Request, context: { params: Promise<{ id: string }> }) {
  // 2026-12-15 連続スイープ 0141 #2: resolve と同じく自前で同オリジン確認
  // (/api/support は公開プレフィックスで middleware の CSRF を素通りする)。
  if (!isSameOriginRequest(req)) {
    return NextResponse.json({ error: "オリジンが一致しません" }, { status: 403 });
  }
  const adminSession = await requireAdminSession();
  if (!adminSession) return NextResponse.json({ error: "権限なし" }, { status: 403 });
  // 2026-12-11 連続スイープ 0941 #9: チケットクローズも 10回/分まで (兄弟 resolve は 5回/時あり)。
  if (isRateLimited(`support-close:${adminSession.user.id}`, 10, 60_000)) {
    return NextResponse.json({ error: "操作が多すぎます。少し待ってください" }, { status: 429 });
  }
  const params = await context.params;
  const ticket = await prisma.supportTicket.findUnique({ where: { id: params.id }, select: { id: true, status: true } });
  if (!ticket) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  if (ticket.status !== "open") return NextResponse.json({ ok: true, alreadyClosed: true });
  await prisma.supportTicket.update({
    where: { id: params.id },
    data: { status: "resolved", resolvedAt: new Date() },
  });
  return NextResponse.json({ ok: true, alreadyClosed: false });
}
