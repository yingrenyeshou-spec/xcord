import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAdminSession } from "@/lib/requireAdmin";

export async function DELETE(_: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  // C5: JWT クレームではなく DB の isAdmin を再確認する
  if (!(await requireAdminSession())) return NextResponse.json({ error: "権限なし" }, { status: 403 });

  const note = await prisma.siteUpdateNote.findUnique({ where: { id: params.id } });
  if (!note) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  if (note.postedAt) return NextResponse.json({ error: "投稿済みの項目は削除できません" }, { status: 400 });

  await prisma.siteUpdateNote.delete({ where: { id: params.id } });
  return NextResponse.json({ ok: true });
}
