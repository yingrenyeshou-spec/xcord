import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAdminSession } from "@/lib/requireAdmin";
import { isRateLimited } from "@/lib/rateLimit";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";

export async function POST(req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  // C5: JWT クレームではなく DB の isAdmin を再確認する
  const session = await requireAdminSession();
  if (!session) return NextResponse.json({ error: "権限なし" }, { status: 403 });
  // 2026-12-11 連続スイープ 0141 #5: バッジの付与・剥奪は 10回/分まで (管理者セッション奪取時の連打を防ぐ)
  if (isRateLimited(`admin-user-verify:${session.user.id}`, 10, 60_000)) {
    return NextResponse.json({ error: "操作が多すぎます。少し待ってください" }, { status: 429 });
  }

  // 2026-12-15 連続スイープ 0141 #1: 生 req.json() を parseJsonBody に寄せる (1MB 上限・413。
  // チャンク転送でも上限が効く)。不正 JSON・空ボディは従来通り {} 扱い。
  let body: any;
  try {
    body = (await parseJsonBody(req)) ?? {};
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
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
