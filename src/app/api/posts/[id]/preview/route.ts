import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

// DM・サーバーのチャンネルに貼られた投稿リンクを埋め込みカードとして表示するための軽量エンドポイント。
// /api/posts/[id] (スレッド全体+返信) より大幅に軽く、埋め込みカードに必要な情報だけを返す。
const authorSelect = {
  id: true,
  username: true,
  displayName: true,
  avatarUrl: true,
  isPrivate: true,
  isVerified: true,
  isAdmin: true,
} as const;

export async function GET(_: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  const meId = session?.user?.id;
  const isAdmin = !!session?.user?.isAdmin;

  const post = await prisma.post.findUnique({
    where: { id: params.id },
    select: {
      id: true,
      content: true,
      aiAnswer: true,
      images: true,
      imageUrl: true,
      createdAt: true,
      isAnnouncement: true,
      authorId: true,
      author: { select: authorSelect },
      _count: { select: { replies: true, reposts: true } },
      reactions: { where: { emoji: "❤️" }, select: { id: true } },
    },
  });
  if (!post) return NextResponse.json({ error: "見つかりません" }, { status: 404 });

  // 鍵アカウントの投稿は、本人・管理者・フォロワーのみ埋め込み表示できる(投稿詳細ページと同じ扱い)
  if (post.author?.isPrivate && !isAdmin && meId !== post.authorId) {
    const following = meId
      ? await prisma.follow.findFirst({ where: { followerId: meId, followingId: post.authorId } })
      : null;
    if (!following) return NextResponse.json({ error: "鍵アカウントの投稿です" }, { status: 403 });
  }

  const { reactions, _count, ...rest } = post;
  return NextResponse.json({
    ...rest,
    counts: { replies: _count.replies, reposts: _count.reposts, likes: reactions.length },
  });
}
