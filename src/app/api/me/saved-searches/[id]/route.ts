import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";

// DELETE /api/me/saved-searches/[id] → 保存した検索を削除
export async function DELETE(_req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-12-08 連続スイープ 0741 #10: POST と同じくユーザー単位 10回/分
  // に制限する。従来は制限がなく、保存済み検索を一瞬で全削除できた。
  if (isRateLimited(`saved-search:delete:${session.user.id}`, 10, 60_000)) {
    return NextResponse.json({ error: "削除回数が多すぎます。少し待ってください" }, { status: 429 });
  }
  await prisma.savedSearch.deleteMany({ where: { id: params.id, userId: session.user.id } });
  return NextResponse.json({ ok: true });
}
