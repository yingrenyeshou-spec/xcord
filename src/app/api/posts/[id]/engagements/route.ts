import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

const userSelect = { id: true, username: true, displayName: true, avatarUrl: true, isPrivate: true, isVerified: true, isAdmin: true } as const;

export async function GET(_: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const post = await prisma.post.findUnique({ where: { id: params.id }, select: { id: true, authorId: true, author: { select: { isPrivate: true } } } });
  if (!post) return NextResponse.json({ error: "投稿が見つかりません" }, { status: 404 });
  if (post.author?.isPrivate && post.authorId !== session.user.id && !session.user.isAdmin) {
    const follow = await prisma.follow.findUnique({ where: { followerId_followingId: { followerId: session.user.id, followingId: post.authorId } }, select: { id: true } });
    if (!follow) return NextResponse.json({ error: "鍵アカウントの投稿です" }, { status: 403 });
  }

  const [likes, reposts, quotes] = await Promise.all([
    prisma.postReaction.findMany({ where: { postId: params.id, emoji: "❤️" }, orderBy: { createdAt: "asc" }, take: 100, include: { user: { select: userSelect } } }),
    prisma.repost.findMany({ where: { postId: params.id }, orderBy: { createdAt: "asc" }, take: 100, include: { user: { select: userSelect } } }),
    prisma.post.findMany({ where: { quotePostId: params.id }, orderBy: { createdAt: "asc" }, take: 100, select: { createdAt: true, author: { select: userSelect } } }),
  ]);

  const map = (rows: any[]) => rows.map((r) => ({ ...r.user, reactedAt: r.createdAt }));
  return NextResponse.json({ likes: map(likes), reposts: map(reposts), quotes: quotes.map((r) => ({ ...r.author, reactedAt: r.createdAt })) });
}
