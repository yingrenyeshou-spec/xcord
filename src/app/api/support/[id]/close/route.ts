import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAdminSession } from "@/lib/requireAdmin";

// 管理者: バグ報告・要望・問い合わせチケットを対応済みにする。
// パスワードリセット用の /api/support/[id]/resolve とは別経路で、
// パスワード入力は不要 (新パスワードを要求しない)。
export async function POST(_req: Request, context: { params: Promise<{ id: string }> }) {
  if (!(await requireAdminSession())) return NextResponse.json({ error: "権限なし" }, { status: 403 });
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
