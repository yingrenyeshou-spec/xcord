import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { canInteractWithPost } from "@/lib/postAccess";

const userSelect = { id: true, username: true, displayName: true, avatarUrl: true, isPrivate: true, isVerified: true, isAdmin: true } as const;

export async function GET(_: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const post = await prisma.post.findUnique({ where: { id: params.id }, include: { author: { select: { isPrivate: true } } } });
  if (!post) return NextResponse.json({ error: "投稿が見つかりません" }, { status: 404 });
  // B3: 鍵アカウントだけでなく visibility/ブロック/ミュートも判定する。
  const allowed = await canInteractWithPost({
    meId: session.user.id,
    isAdmin: !!session.user.isAdmin,
    authorId: post.authorId,
    visibility: post.visibility,
    authorPrivate: post.author?.isPrivate,
  });
  if (!allowed) return NextResponse.json({ error: "この投稿は表示できません" }, { status: 403 });

  const [likes, reposts, quotes] = await Promise.all([
    prisma.postReaction.findMany({ where: { postId: params.id, emoji: "❤️" }, orderBy: { createdAt: "asc" }, take: 100, include: { user: { select: userSelect } } }),
    prisma.repost.findMany({ where: { postId: params.id }, orderBy: { createdAt: "asc" }, take: 100, include: { user: { select: userSelect } } }),
    prisma.post.findMany({ where: { quotePostId: params.id }, orderBy: { createdAt: "asc" }, take: 100, select: { createdAt: true, author: { select: userSelect } } }),
  ]);

  const map = (rows: any[]) => rows.map((r) => ({ ...r.user, reactedAt: r.createdAt }));
  return NextResponse.json({ likes: map(likes), reposts: map(reposts), quotes: quotes.map((r) => ({ ...r.author, reactedAt: r.createdAt })) });
}
