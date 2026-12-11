import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAdminSession } from "@/lib/requireAdmin";
import { isRateLimited } from "@/lib/rateLimit";

export async function DELETE(_: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  // C5: JWT クレームではなく DB の isAdmin を再確認する
  const session = await requireAdminSession();
  if (!session) return NextResponse.json({ error: "権限なし" }, { status: 403 });
  // 2026-12-11 連続スイープ 0141 #5: 更新ノートの削除は 10回/分まで (管理者セッション奪取時の連打を防ぐ)
  if (isRateLimited(`admin-update-note-delete:${session.user.id}`, 10, 60_000)) {
    return NextResponse.json({ error: "操作が多すぎます。少し待ってください" }, { status: 429 });
  }

  const note = await prisma.siteUpdateNote.findUnique({ where: { id: params.id } });
  if (!note) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  if (note.postedAt) return NextResponse.json({ error: "投稿済みの項目は削除できません" }, { status: 400 });

  await prisma.siteUpdateNote.delete({ where: { id: params.id } });
  return NextResponse.json({ ok: true });
}
