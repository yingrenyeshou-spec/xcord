import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { shouldNotify } from "@/lib/notifyPrefs";
import { pushNotification } from "@/lib/realtimeNotify";

export async function POST(_: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });

  const userId = session.user.id;
  const postId = params.id;
  const existing = await prisma.repost.findUnique({ where: { userId_postId: { userId, postId } } });
  if (existing) {
    await prisma.repost.delete({ where: { id: existing.id } });
    // リポストを取り消したら、それによって届いていた通知も消す
    const post = await prisma.post.findUnique({ where: { id: postId }, select: { authorId: true } });
    if (post) {
      await prisma.notification.deleteMany({
        where: { type: "repost", recipientId: post.authorId, actorId: userId, entityId: postId },
      });
    }
    return NextResponse.json({ reposted: false });
  }
  await prisma.repost.create({ data: { userId, postId } });

  const post = await prisma.post.findUnique({ where: { id: postId } });
  if (post && post.authorId !== userId && (await shouldNotify(post.authorId, "repost"))) {
    await prisma.notification.create({
      data: {
        type: "repost",
        recipientId: post.authorId,
        actorId: userId,
        entityId: postId,
        preview: post.content ? post.content.slice(0, 140) : null,
      },
    });
    await pushNotification({
      recipientId: post.authorId,
      type: "repost",
      actorId: userId,
      entityId: postId,
      preview: post.content ? post.content.slice(0, 140) : null,
    });
  }
  return NextResponse.json({ reposted: true });
}
