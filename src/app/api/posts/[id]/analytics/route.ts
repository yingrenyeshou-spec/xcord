import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { requireAdminSession } from "@/lib/requireAdmin";
import { isRateLimited } from "@/lib/rateLimit";

// 投稿の分析（B-47）。X の「アクティビティを表示」と同じく、
// 投稿者本人（または管理者）だけが見られる。
export async function GET(_: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  if (isRateLimited(`post-analytics:${session.user.id}`, 30, 60_000)) {
    return NextResponse.json({ error: "操作が多すぎます。少し待ってください" }, { status: 429 });
  }
  const post = await prisma.post.findUnique({
    where: { id: params.id },
    select: {
      id: true,
      authorId: true,
      createdAt: true,
      viewCount: true,
      // 2026-12-15 連続スイープ 0341 #7: _count.replies はゴミ箱入りの
      // 返信も数えるため使わない (下で deletedAt: null で数え直す)。
      _count: { select: { reposts: true } },
    },
  });
  if (!post) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  // JWT の isAdmin クレームは降格後も最大 30 日残るため、管理者判定は DB で再確認する。
  const isAdmin = (session?.user as any)?.isAdmin ? !!(await requireAdminSession()) : false;
  if (post.authorId !== session.user.id && !isAdmin) {
    return NextResponse.json({ error: "この投稿の分析は投稿者だけが見られます" }, { status: 403 });
  }
  const [likes, bookmarks, reactionGroups, replies] = await Promise.all([
    prisma.postReaction.count({ where: { postId: params.id, emoji: "❤️" } }),
    prisma.bookmark.count({ where: { postId: params.id } }),
    prisma.postReaction.groupBy({
      by: ["emoji"],
      where: { postId: params.id },
      _count: { emoji: true },
      orderBy: { _count: { emoji: "desc" } },
      take: 5,
    }),
    // prisma.post.count は拡張 (src/lib/prisma.ts) が deletedAt: null を
    // 足すため、ゴミ箱入り返信を数えない。
    prisma.post.count({ where: { parentId: params.id } }),
  ]);
  const engagements = likes + post._count.reposts + replies + bookmarks;
  return NextResponse.json({
    viewCount: post.viewCount || 0,
    likes,
    reposts: post._count.reposts,
    replies,
    bookmarks,
    engagements,
    engagementRate: post.viewCount > 0 ? Math.round((engagements / post.viewCount) * 1000) / 10 : 0,
    topReactions: reactionGroups.map((g) => ({ emoji: g.emoji, count: g._count.emoji })),
    createdAt: post.createdAt,
  });
}
