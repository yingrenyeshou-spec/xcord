import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { canInteractWithPost } from "@/lib/postAccess";

export async function POST(_: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });

  const userId = session.user.id;
  const postId = params.id;
  const existing = await prisma.like.findUnique({ where: { userId_postId: { userId, postId } } });

  if (existing) {
    // 解除は自分の既存データを消すだけで情報を漏らさないため、ゲートなしで許可する
    await prisma.like.delete({ where: { id: existing.id } });
    return NextResponse.json({ liked: false });
  }

  // P0-2: 作成前に投稿の存在・可視性（鍵アカ/visibility/ブロック/ミュート）を確認する。
  // 従来は投稿の存在確認すらなく、見られないはずの投稿にもいいねでき、
  // 通知の preview で内容が投稿者に伝わっていた。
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

  await prisma.like.create({ data: { userId, postId } });

  if (post.authorId !== userId) {
    await prisma.notification.create({
      data: {
        type: "like",
        recipientId: post.authorId,
        actorId: userId,
        entityId: postId,
        preview: post.content ? post.content.slice(0, 140) : null,
      },
    });
  }
  return NextResponse.json({ liked: true });
}
