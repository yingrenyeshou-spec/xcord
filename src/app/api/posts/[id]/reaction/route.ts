import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { shouldNotify } from "@/lib/notifyPrefs";
import { pushNotification } from "@/lib/realtimeNotify";

export async function POST(req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const body = await req.json();
  const emoji = String(body.emoji || "").slice(0, 8);
  if (!emoji) return NextResponse.json({ error: "emoji必須" }, { status: 400 });

  const userId = session.user.id;
  const postId = params.id;
  const existing = await prisma.postReaction.findUnique({ where: { userId_postId_emoji: { userId, postId, emoji } } });

  let reacted: boolean;
  if (existing) {
    await prisma.postReaction.delete({ where: { id: existing.id } });
    reacted = false;
    // リアクションを取り消したら、それによって届いていた通知(いいね/リアクション)も消す
    const post = await prisma.post.findUnique({ where: { id: postId }, select: { authorId: true } });
    if (post) {
      await prisma.notification.deleteMany({
        where: {
          type: emoji === "❤️" ? "like" : "reaction",
          recipientId: post.authorId,
          actorId: userId,
          entityId: postId,
        },
      });
    }
  } else {
    await prisma.postReaction.create({ data: { userId, postId, emoji } });
    reacted = true;
    const post = await prisma.post.findUnique({ where: { id: postId } });
    const notifType = emoji === "❤️" ? "like" : "reaction";
    if (post && post.authorId !== userId && (await shouldNotify(post.authorId, notifType))) {
      await prisma.notification.create({
        data: {
          type: notifType,
          recipientId: post.authorId,
          actorId: userId,
          entityId: postId,
          preview: post.content ? post.content.slice(0, 140) : null,
        },
      });
      await pushNotification({
        recipientId: post.authorId,
        type: notifType,
        actorId: userId,
        entityId: postId,
        preview: post.content ? post.content.slice(0, 140) : null,
      });
    }
  }
  return NextResponse.json({ emoji, reacted, userId });
}
