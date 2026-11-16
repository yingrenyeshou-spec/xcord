import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { pushDmReaction } from "@/lib/realtimeNotify";
import { isRateLimited } from "@/lib/rateLimit";
import { isValidReactionEmoji } from "@/lib/validation";

export async function POST(req: Request, context: { params: Promise<{ userId: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  if (isRateLimited(`dm-reaction:${session.user.id}`, 40, 30_000)) {
    return NextResponse.json({ error: "リアクションが多すぎます。少し待ってください" }, { status: 429 });
  }
  const body = await req.json().catch(() => ({}));
  const emoji = String(body.emoji || "").trim().slice(0, 16);
  const messageId = String(body.messageId || "");
  if (!emoji || !messageId) return NextResponse.json({ error: "パラメータ不足" }, { status: 400 });
  // 17:41 11-15 #3: 任意の16文字テキストはリアクションにできない。絵文字1文字か :name: 形式だけ。
  if (!isValidReactionEmoji(emoji)) return NextResponse.json({ error: "絵文字が不正です" }, { status: 400 });

  const userId = session.user.id;
  const message = await prisma.directMessage.findUnique({ where: { id: messageId }, select: { senderId: true, receiverId: true } });
  if (!message) return NextResponse.json({ error: "メッセージが見つかりません" }, { status: 404 });
  if (message.senderId !== userId && message.receiverId !== userId) return NextResponse.json({ error: "アクセス権がありません" }, { status: 403 });
  const partnerId = message.senderId === userId ? message.receiverId : message.senderId;
  if (partnerId !== params.userId) return NextResponse.json({ error: "会話が一致しません" }, { status: 403 });
  const existing = await prisma.dMReaction.findUnique({ where: { userId_messageId_emoji: { userId, messageId, emoji } } });

  let reacted: boolean;
  if (existing) {
    await prisma.dMReaction.delete({ where: { id: existing.id } });
    reacted = false;
  } else {
    await prisma.dMReaction.create({ data: { userId, messageId, emoji } });
    reacted = true;
  }
  pushDmReaction(userId, params.userId, { messageId, emoji, reacted, userId });
  return NextResponse.json({ messageId, emoji, reacted, userId });
}
