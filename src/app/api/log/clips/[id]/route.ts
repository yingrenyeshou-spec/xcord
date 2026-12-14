import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

// DELETE: 自分のクリップを消す
export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const { id } = await params;
  const clip = await prisma.logClip.findUnique({ where: { id }, select: { authorId: true } });
  if (!clip) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  if (clip.authorId !== session.user.id) return NextResponse.json({ error: "自分のものだけ消せます" }, { status: 403 });
  await prisma.logClip.delete({ where: { id } });
  return NextResponse.json({ ok: true });
}
