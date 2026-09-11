import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { pushChannelReaction } from "@/lib/realtimeNotify";

export async function POST(req: Request, context: { params: Promise<{ id: string; msgId: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const body = await req.json();
  const emoji = String(body.emoji || "").slice(0, 8);
  if (!emoji) return NextResponse.json({ error: "emoji必須" }, { status: 400 });

  const userId = session.user.id;
  const messageId = params.msgId;
  const existing = await prisma.channelReaction.findUnique({ where: { userId_messageId_emoji: { userId, messageId, emoji } } });

  let reacted: boolean;
  if (existing) {
    await prisma.channelReaction.delete({ where: { id: existing.id } });
    reacted = false;
  } else {
    await prisma.channelReaction.create({ data: { userId, messageId, emoji } });
    reacted = true;
  }
  pushChannelReaction(params.id, { messageId, emoji, reacted, userId });
  return NextResponse.json({ messageId, emoji, reacted, userId });
}
