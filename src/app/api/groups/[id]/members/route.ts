import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

// メンバーの追加(既存メンバーなら誰でも招待可能)
export async function POST(req: Request, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const me = await prisma.groupMember.findUnique({
    where: { conversationId_userId: { conversationId: params.id, userId: session.user.id } },
  });
  if (!me) return NextResponse.json({ error: "このグループのメンバーではありません" }, { status: 403 });

  const body = await req.json();
  const userId = String(body.userId || "");
  if (!userId) return NextResponse.json({ error: "userIdが必要です" }, { status: 400 });

  await prisma.groupMember.upsert({
    where: { conversationId_userId: { conversationId: params.id, userId } },
    update: {},
    create: { conversationId: params.id, userId },
  });
  return NextResponse.json({ ok: true });
}
