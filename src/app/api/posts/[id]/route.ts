import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

const authorSelect = {
  id: true,
  username: true,
  displayName: true,
  avatarUrl: true,
  isPrivate: true,
  isVerified: true,
  isAdmin: true,
} as const;
const MAX_DEPTH = 12;

function canViewPrivateContent({
  meId,
  isAdmin,
  authorId,
  authorPrivate,
  allowedAuthorIds,
}: {
  meId?: string;
  isAdmin?: boolean;
  authorId: string;
  authorPrivate?: boolean | null;
  allowedAuthorIds: Set<string>;
}) {
  if (isAdmin) return true;
  if (!authorPrivate) return true;
  if (meId && meId === authorId) return true;
  return allowedAuthorIds.has(authorId);
}

async function getAllowedAuthorIds(meId?: string) {
  if (!meId) return new Set<string>();
  const follows = await prisma.follow.findMany({
    where: { followerId: meId },
    select: { followingId: true },
  });
  return new Set<string>(follows.map((f) => f.followingId));
}

export async function GET(_: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  const meId = session?.user?.id;
  const isAdmin = !!session?.user?.isAdmin;
  const allowedAuthorIds = await getAllowedAuthorIds(meId);
  const bookmarkedIds = meId
    ? new Set((await prisma.bookmark.findMany({ where: { userId: meId }, select: { postId: true } })).map((b) => b.postId))
    : new Set<string>();

  const replyInclude = {
    author: { select: authorSelect },
    _count: { select: { reposts: true, replies: true } },
    reactions: { select: { userId: true, emoji: true } },
    reposts: meId ? { where: { userId: meId }, select: { id: true } } : false,
    quotePost: {
      select: {
        id: true,
        content: true,
        images: true,
        imageUrl: true,
        createdAt: true,
        authorId: true,
        isAnnouncement: true,
        author: { select: authorSelect },
      },
    },
  } as const;

  const post = await prisma.post.findUnique({
    where: { id: params.id },
    include: {
      author: { select: authorSelect },
      parent: { select: { id: true, author: { select: authorSelect } } },
      _count: { select: { reposts: true, replies: true } },
      reactions: { select: { userId: true, emoji: true } },
      reposts: meId ? { where: { userId: meId }, select: { id: true } } : false,
      quotePost: {
        select: {
          id: true,
          content: true,
          images: true,
          imageUrl: true,
          createdAt: true,
          authorId: true,
          isAnnouncement: true,
          author: { select: authorSelect },
        },
      },
    },
  });
  if (!post) return NextResponse.json({ error: "見つかりません" }, { status: 404 });

  const canView = canViewPrivateContent({
    meId,
    isAdmin,
    authorId: post.authorId,
    authorPrivate: post.author?.isPrivate,
    allowedAuthorIds,
  });
  if (!canView) return NextResponse.json({ error: "鍵アカウントの投稿です" }, { status: 403 });

  // 祖先スレッド(この投稿が返信している元投稿を、遡れるところまで遡って取得)
  // タイムライン上で「何に対する返信か」がひと目で分かるよう、本文付きで返す。
  const ancestors: any[] = [];
  {
    let cursorParentId: string | null | undefined = post.parentId;
    let guard = 0;
    while (cursorParentId && guard < MAX_DEPTH) {
      const anc = await prisma.post.findUnique({
        where: { id: cursorParentId },
        include: replyInclude,
      });
      if (!anc) break;
      const canViewAnc = canViewPrivateContent({
        meId,
        isAdmin,
        authorId: anc.authorId,
        authorPrivate: anc.author?.isPrivate,
        allowedAuthorIds,
      });
      if (!canViewAnc) break;
      ancestors.unshift(anc);
      cursorParentId = anc.parentId;
      guard += 1;
    }
  }

  const allReplies: any[] = [];
  let parentIds = [params.id];
  for (let depth = 0; depth < MAX_DEPTH && parentIds.length > 0; depth += 1) {
    const level = await prisma.post.findMany({
      where: { parentId: { in: parentIds } },
      orderBy: { createdAt: "asc" },
      include: replyInclude,
    });
    if (level.length === 0) break;
    const visibleLevel = level.filter((r) =>
      canViewPrivateContent({
        meId,
        isAdmin,
        authorId: r.authorId,
        authorPrivate: r.author?.isPrivate,
        allowedAuthorIds,
      })
    );
    allReplies.push(...visibleLevel);
    parentIds = visibleLevel.map((p) => p.id);
  }
  allReplies.sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());

  const shape = (p: any) => ({
    ...p,
    liked: (p.reactions || []).some((r: any) => r.emoji === "❤️" && r.userId === meId),
    reposted: (p.reposts && p.reposts.length > 0) || false,
    bookmarked: bookmarkedIds.has(p.id),
    quotePost: p.quotePost && canViewPrivateContent({
      meId,
      isAdmin,
      authorId: p.quotePost.authorId,
      authorPrivate: p.quotePost.author?.isPrivate,
      allowedAuthorIds,
    }) ? p.quotePost : null,
  });

  const byId = new Map<string, any>([[post.id, post], ...allReplies.map((r) => [r.id, r] as const)]);
  const shapedReplies = allReplies.map((r) => {
    const extra: any = {};
    if (r.parentId !== params.id) {
      const parentAuthor = byId.get(r.parentId)?.author;
      if (parentAuthor) extra.replyToUsername = parentAuthor.username;
    }
    return { ...shape(r), ...extra };
  });

  return NextResponse.json({ ...shape(post), ancestors: ancestors.map(shape), replies: shapedReplies });
}

export async function DELETE(_: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const post = await prisma.post.findUnique({ where: { id: params.id } });
  if (!post) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  if (post.authorId !== session.user.id && !session.user.isAdmin) {
    return NextResponse.json({ error: "権限がありません" }, { status: 403 });
  }
  await prisma.post.delete({ where: { id: params.id } });
  // 削除されたツイートに紐づく通知(いいね/リアクション/リポスト/メンションなど)も消す
  await prisma.notification.deleteMany({ where: { entityId: params.id } });
  return NextResponse.json({ ok: true });
}
