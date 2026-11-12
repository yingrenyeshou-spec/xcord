import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { userListPatchSchema } from "@/lib/validation";
import { prismaErrorResponse } from "@/lib/apiErrors";

// P2-3: リスト 1 件の取得・名前変更・削除。すべて所有者のみ。
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const { id } = await params;
  const list = await prisma.userList.findUnique({
    where: { id },
    include: {
      members: {
        orderBy: { addedAt: "desc" },
        include: { user: { select: { id: true, username: true, displayName: true, avatarUrl: true } } },
      },
    },
  });
  if (!list || list.ownerId !== session.user.id) {
    return NextResponse.json({ error: "リストが見つかりません" }, { status: 404 });
  }
  return NextResponse.json(list);
}

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const { id } = await params;
  const parsed = userListPatchSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "入力内容が不正です" }, { status: 400 });
  const list = await prisma.userList.findUnique({ where: { id }, select: { ownerId: true } });
  if (!list || list.ownerId !== session.user.id) {
    return NextResponse.json({ error: "リストが見つかりません" }, { status: 404 });
  }
  try {
    const updated = await prisma.userList.update({
      where: { id },
      data: {
        ...(parsed.data.name !== undefined ? { name: parsed.data.name } : {}),
        ...(parsed.data.description !== undefined ? { description: parsed.data.description } : {}),
      },
    });
    return NextResponse.json(updated);
  } catch (err) {
    return prismaErrorResponse(err, "PATCH /api/lists/[id]");
  }
}

export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const { id } = await params;
  const list = await prisma.userList.findUnique({ where: { id }, select: { ownerId: true } });
  if (!list || list.ownerId !== session.user.id) {
    return NextResponse.json({ error: "リストが見つかりません" }, { status: 404 });
  }
  await prisma.userList.delete({ where: { id } });
  return NextResponse.json({ ok: true });
}
