import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { canInteractWithPost, getExcludedAuthorIds } from "@/lib/postAccess";
import { canViewPost, getCloseFriendOwnerIds, getFollowingIds } from "@/lib/visibility";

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
    prisma.post.findMany({ where: { quotePostId: params.id }, orderBy: { createdAt: "asc" }, take: 100, select: { createdAt: true, authorId: true, visibility: true, author: { select: userSelect } } }),
  ]);

  // 2026-11-20 11:41 #8: quotes 側も各引用投稿に閲覧ゲートを適用する。
  // likes/reposts 側は対象投稿への canInteractWithPost でゲート済みだが、
  // quotes は引用投稿ごとの visibility・鍵アカ・ブロック/ミュートを
  // 見ていなかった。判定用の集合は一度だけ取得して全引用に使い回す。
  // ゲート後の件数が減ることは許容する（take: 100 のまま）。
  const isAdmin = !!session.user.isAdmin;
  const [followingIds, closeFriendOwnerIds, excludedAuthorIds] = await Promise.all([
    getFollowingIds(session.user.id),
    getCloseFriendOwnerIds(session.user.id),
    getExcludedAuthorIds(session.user.id),
  ]);
  const visibleQuotes = quotes.filter((q) => {
    if (isAdmin) return true;
    if (session.user.id === q.authorId) return true;
    if (q.author?.isPrivate && !followingIds.has(q.authorId)) return false;
    if (
      !canViewPost({
        meId: session.user.id,
        isAdmin,
        authorId: q.authorId,
        visibility: q.visibility,
        followingIds,
        closeFriendOwnerIds,
      })
    )
      return false;
    if (excludedAuthorIds.has(q.authorId)) return false;
    return true;
  });

  const map = (rows: any[]) => rows.map((r) => ({ ...r.user, reactedAt: r.createdAt }));
  return NextResponse.json({ likes: map(likes), reposts: map(reposts), quotes: visibleQuotes.map((r) => ({ ...r.author, reactedAt: r.createdAt })) });
}
