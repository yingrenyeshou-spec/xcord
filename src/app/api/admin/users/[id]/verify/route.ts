import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAdminSession } from "@/lib/requireAdmin";

export async function POST(req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  // C5: JWT クレームではなく DB の isAdmin を再確認する
  if (!(await requireAdminSession())) return NextResponse.json({ error: "権限なし" }, { status: 403 });

  const body = await req.json().catch(() => ({}));
  const value = !!body.value;
  const user = await prisma.user.findUnique({ where: { id: params.id }, select: { id: true, isAdmin: true } });
  if (!user) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  if (user.isAdmin) return NextResponse.json({ error: "管理アカウントは常に金色バッジです" }, { status: 400 });

  const updated = await prisma.user.update({
    where: { id: params.id },
    data: { isVerified: value },
    select: { id: true, isVerified: true },
  });
  return NextResponse.json(updated);
}
