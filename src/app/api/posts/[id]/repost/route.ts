import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { shouldNotify } from "@/lib/notifyPrefs";
import { pushNotification } from "@/lib/realtimeNotify";
import { canInteractWithPost } from "@/lib/postAccess";

export async function POST(_: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });

  const userId = session.user.id;
  const postId = params.id;
  const existing = await prisma.repost.findUnique({ where: { userId_postId: { userId, postId } } });
  if (existing) {
    // 解除は自分の既存データを消すだけで情報を漏らさないため、ゲートなしで許可する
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

  // P0-2: 作成前に投稿の存在・可視性（鍵アカ/visibility/ブロック/ミュート）を確認する。
  // リポストは自分の公開プロフィールにも出るため、見られない投稿のリポストは塞ぐ。
  const post = await prisma.post.findUnique({
    where: { id: postId },
    include: { author: { select: { isPrivate: true } } },
  });
  if (!post) return NextResponse.json({ error: "投稿が見つかりません" }, { status: 404 });
  const allowed = await canInteractWithPost({
    meId: userId,
    isAdmin: !!session.user.isAdmin,
    authorId: post.authorId,
    visibility: post.visibility,
    authorPrivate: post.author?.isPrivate,
  });
  if (!allowed) return NextResponse.json({ error: "この投稿は表示できません" }, { status: 403 });

  await prisma.repost.create({ data: { userId, postId } });

  if (post.authorId !== userId && (await shouldNotify(post.authorId, "repost"))) {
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
