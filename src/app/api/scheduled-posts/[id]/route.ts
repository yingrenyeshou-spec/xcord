import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

// DELETE /api/scheduled-posts/[id] → 予約を取り消す（本人のみ）
export async function DELETE(_req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const deleted = await prisma.scheduledPost.deleteMany({ where: { id: params.id, authorId: session.user.id } });
  if (deleted.count === 0) return NextResponse.json({ error: "予約投稿が見つかりません" }, { status: 404 });
  return NextResponse.json({ ok: true });
}
