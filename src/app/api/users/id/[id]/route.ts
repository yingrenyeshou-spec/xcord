import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

export async function GET(_: Request, context: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const { id } = await context.params;
  const user = await prisma.user.findUnique({ where: { id }, select: { id: true, username: true, displayName: true, avatarUrl: true, bio: true, isVerified: true } });
  if (!user) return NextResponse.json({ error: "ユーザーが見つかりません" }, { status: 404 });
  return NextResponse.json(user);
}
