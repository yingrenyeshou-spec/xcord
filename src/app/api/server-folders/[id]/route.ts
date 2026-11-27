import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { prismaErrorResponse } from "@/lib/apiErrors";
import { safeText } from "@/lib/validation";

// P2-4: フォルダ 1 件の名前変更・削除。すべて所有者 (自分) のみ。
// 削除時は中のサーバーの folderId が SetNull で未分類に戻る。
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const { id } = await params;
  let body: any = null;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "リクエストの形式が不正です" }, { status: 400 });
  }
  const name = String(body?.name || "").trim().slice(0, 30);
  if (!name) return NextResponse.json({ error: "フォルダ名が必要です" }, { status: 400 });
  // 2026-11-27 連続スイープ #28: POST と同じ制御文字チェックを PATCH にも適用する。
  if (!safeText(30).safeParse(name).success) {
    return NextResponse.json({ error: "フォルダ名に制御文字は使用できません" }, { status: 400 });
  }
  const folder = await prisma.serverFolder.findUnique({ where: { id }, select: { userId: true } });
  if (!folder || folder.userId !== session.user.id) {
    return NextResponse.json({ error: "フォルダが見つかりません" }, { status: 404 });
  }
  try {
    const updated = await prisma.serverFolder.update({ where: { id }, data: { name } });
    return NextResponse.json(updated);
  } catch (err) {
    return prismaErrorResponse(err, "PATCH /api/server-folders/[id]");
  }
}

export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const { id } = await params;
  const folder = await prisma.serverFolder.findUnique({ where: { id }, select: { userId: true } });
  if (!folder || folder.userId !== session.user.id) {
    return NextResponse.json({ error: "フォルダが見つかりません" }, { status: 404 });
  }
  await prisma.serverFolder.delete({ where: { id } });
  return NextResponse.json({ ok: true });
}
