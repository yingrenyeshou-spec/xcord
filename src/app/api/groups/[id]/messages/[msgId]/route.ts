import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { decrypt, encrypt } from "@/lib/dmCrypto";

export async function PATCH(req: Request, context: { params: Promise<{ id: string; msgId: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });

  const msg = await prisma.groupMessage.findUnique({ where: { id: params.msgId } });
  if (!msg || msg.conversationId !== params.id) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  if (msg.senderId !== session.user.id) return NextResponse.json({ error: "権限がありません" }, { status: 403 });

  const body = await req.json();
  const content = String(body.content || "").slice(0, 2000);
  if (!content.trim()) return NextResponse.json({ error: "内容が空です" }, { status: 400 });

  const updated = await prisma.groupMessage.update({
    where: { id: params.msgId },
    data: { content: encrypt(content), editedAt: new Date() },
  });
  return NextResponse.json({ ...updated, content: decrypt(updated.content) });
}

export async function DELETE(_: Request, context: { params: Promise<{ id: string; msgId: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });

  const msg = await prisma.groupMessage.findUnique({ where: { id: params.msgId } });
  if (!msg || msg.conversationId !== params.id) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  if (msg.senderId !== session.user.id) return NextResponse.json({ error: "権限がありません" }, { status: 403 });

  await prisma.groupMessage.delete({ where: { id: params.msgId } });
  return NextResponse.json({ ok: true });
}
