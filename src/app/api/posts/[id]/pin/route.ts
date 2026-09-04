import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

// 自分の投稿のピン留め/解除(プロフィール上部に表示するため)
const MAX_PINNED = 5;

export async function POST(_: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });

  const userId = session.user.id;
  const postId = params.id;

  const post = await prisma.post.findUnique({ where: { id: postId }, select: { authorId: true } });
  if (!post) return NextResponse.json({ error: "投稿が見つかりません" }, { status: 404 });
  if (post.authorId !== userId) return NextResponse.json({ error: "自分の投稿のみピン留めできます" }, { status: 403 });

  const user = await prisma.user.findUnique({ where: { id: userId }, select: { pinnedPostIds: true } });
  const current = user?.pinnedPostIds || [];

  let updated: string[];
  let pinned: boolean;
  if (current.includes(postId)) {
    updated = current.filter((id) => id !== postId);
    pinned = false;
  } else {
    if (current.length >= MAX_PINNED) {
      return NextResponse.json({ error: `ピン留めできる投稿は最大${MAX_PINNED}件です` }, { status: 400 });
    }
    updated = [postId, ...current];
    pinned = true;
  }

  await prisma.user.update({ where: { id: userId }, data: { pinnedPostIds: { set: updated } } });

  return NextResponse.json({ pinned, pinnedPostIds: updated });
}
