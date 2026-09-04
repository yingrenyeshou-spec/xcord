import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

export async function POST(req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.isAdmin) return NextResponse.json({ error: "権限なし" }, { status: 403 });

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
