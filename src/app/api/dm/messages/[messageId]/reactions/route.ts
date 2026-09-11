import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

export async function GET(req: Request, context: { params: Promise<{ messageId: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const { searchParams } = new URL(req.url);
  const emoji = String(searchParams.get("emoji") || "").slice(0, 16);
  if (!emoji) return NextResponse.json({ error: "emoji必須" }, { status: 400 });

  const message = await prisma.directMessage.findUnique({ where: { id: params.messageId }, select: { senderId: true, receiverId: true } });
  if (!message) return NextResponse.json({ error: "メッセージが見つかりません" }, { status: 404 });
  if (message.senderId !== session.user.id && message.receiverId !== session.user.id) {
    return NextResponse.json({ error: "アクセス権がありません" }, { status: 403 });
  }

  const rows = await prisma.dMReaction.findMany({
    where: { messageId: params.messageId, emoji },
    orderBy: { createdAt: "asc" },
    take: 100,
    include: {
      user: { select: { id: true, username: true, displayName: true, avatarUrl: true, isPrivate: true, isVerified: true, isAdmin: true } },
    },
  });
  return NextResponse.json({ users: rows.map((r) => ({ ...r.user, reactedAt: r.createdAt })) });
}
