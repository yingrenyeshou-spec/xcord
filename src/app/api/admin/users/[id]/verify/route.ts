import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAdminSession } from "@/lib/requireAdmin";
import { isRateLimited } from "@/lib/rateLimit";

export async function POST(req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  // C5: JWT クレームではなく DB の isAdmin を再確認する
  const session = await requireAdminSession();
  if (!session) return NextResponse.json({ error: "権限なし" }, { status: 403 });
  // 2026-12-11 連続スイープ 0141 #5: バッジの付与・剥奪は 10回/分まで (管理者セッション奪取時の連打を防ぐ)
  if (isRateLimited(`admin-user-verify:${session.user.id}`, 10, 60_000)) {
    return NextResponse.json({ error: "操作が多すぎます。少し待ってください" }, { status: 429 });
  }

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
