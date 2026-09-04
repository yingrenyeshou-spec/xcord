// 個別ユーザーを親しい友達から解除 / 状態確認
import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

export async function GET(_req: Request, context: { params: Promise<{ username: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ isClose: false });
  const target = await prisma.user.findUnique({ where: { username: params.username.toLowerCase() }, select: { id: true } });
  if (!target) return NextResponse.json({ isClose: false });
  const rel = await prisma.closeFriend.findUnique({
    where: { ownerId_targetId: { ownerId: session.user.id, targetId: target.id } },
    select: { id: true },
  });
  return NextResponse.json({ isClose: !!rel });
}

export async function DELETE(_req: Request, context: { params: Promise<{ username: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const target = await prisma.user.findUnique({ where: { username: params.username.toLowerCase() }, select: { id: true } });
  if (!target) return NextResponse.json({ ok: true });
  await prisma.closeFriend.deleteMany({
    where: { ownerId: session.user.id, targetId: target.id },
  });
  return NextResponse.json({ ok: true });
}
