import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

const authorSelect = { id: true, username: true, displayName: true, avatarUrl: true } as const;
const MAX_DEPTH = 12; // 返信の返信...を辿る上限(無限ループ・過負荷防止)

// 投稿詳細 + スレッド(返信を全階層フラットに取得し、流し読みしやすくする)
export async function GET(_: Request, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions);
  const meId = session?.user?.id;

  const replyInclude = {
    author: { select: authorSelect },
    _count: { select: { likes: true, reposts: true, replies: true } },
    reactions: { select: { userId: true, emoji: true } },
    likes: meId ? { where: { userId: meId }, select: { id: true } } : false,
    reposts: meId ? { where: { userId: meId }, select: { id: true } } : false,
  } as const;

  const post = await prisma.post.findUnique({
    where: { id: params.id },
    include: {
      author: { select: authorSelect },
      parent: { select: { id: true, author: { select: authorSelect } } },
      _count: { select: { likes: true, reposts: true, replies: true } },
      reactions: { select: { userId: true, emoji: true } },
      likes: meId ? { where: { userId: meId }, select: { id: true } } : false,
      reposts: meId ? { where: { userId: meId }, select: { id: true } } : false,
    },
  });
  if (!post) return NextResponse.json({ error: "見つかりません" }, { status: 404 });

  // 返信の返信...を階層を辿って全部集める(1画面で流し読みできるように)
  const allReplies: any[] = [];
  let parentIds = [params.id];
  for (let depth = 0; depth < MAX_DEPTH && parentIds.length > 0; depth += 1) {
    const level = await prisma.post.findMany({
      where: { parentId: { in: parentIds } },
      orderBy: { createdAt: "asc" },
      include: replyInclude,
    });
    if (level.length === 0) break;
    allReplies.push(...level);
    parentIds = level.map((p) => p.id);
  }
  allReplies.sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());

  const shape = (p: any) => ({
    ...p,
    liked: (p.likes && p.likes.length > 0) || false,
    reposted: (p.reposts && p.reposts.length > 0) || false,
  });

  // ルート投稿への直接返信でないもの(=返信の返信)には、誰への返信かのヒントを付ける
  const byId = new Map<string, any>([[post.id, post], ...allReplies.map((r) => [r.id, r] as const)]);
  const shapedReplies = allReplies.map((r) => {
    const extra: any = {};
    if (r.parentId !== params.id) {
      const parentAuthor = byId.get(r.parentId)?.author;
      if (parentAuthor) extra.replyToUsername = parentAuthor.username;
    }
    return { ...shape(r), ...extra };
  });

  return NextResponse.json({ ...shape(post), replies: shapedReplies });
}

export async function DELETE(_: Request, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const post = await prisma.post.findUnique({ where: { id: params.id } });
  if (!post) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  if (post.authorId !== session.user.id && !session.user.isAdmin) {
    return NextResponse.json({ error: "権限がありません" }, { status: 403 });
  }
  await prisma.post.delete({ where: { id: params.id } });
  return NextResponse.json({ ok: true });
}
