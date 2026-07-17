import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { extractMentions } from "@/lib/mentions";
import { isRateLimited } from "@/lib/rateLimit";
import { filterNotifiable, shouldNotify } from "@/lib/notifyPrefs";

const authorSelect = { id: true, username: true, displayName: true, avatarUrl: true } as const;

// タイムライン取得(最新順)
// scope: all / following / user (投稿+リポスト) / likes (いいねした投稿)
export async function GET(req: Request) {
  const session = await getServerSession(authOptions);
  const { searchParams } = new URL(req.url);
  const scope = searchParams.get("scope") || "all";
  const userId = searchParams.get("userId");
  const meId = session?.user?.id;

  const postInclude = {
    author: { select: authorSelect },
    _count: { select: { reposts: true, replies: true } },
    reposts: meId ? { where: { userId: meId }, select: { id: true } } : false,
    reactions: { select: { userId: true, emoji: true } },
  } as const;

  // いいね(♥️)は PostReaction に統一。投稿本文のいいねボタンもこのデータで
  // 判定しているので、ここも同じソースを見ないと「いいねしたのにいいね一覧に
  // 出てこない」「件数が食い違う」といった不具合が起きる。
  const shape = (p: any, extra: any = {}) => ({
    ...p,
    liked: (p.reactions || []).some((r: any) => r.emoji === "❤️" && r.userId === meId),
    reposted: (p.reposts && p.reposts.length > 0) || false,
    ...extra,
  });

  // 指定したID一覧の投稿を取得(ピン留め投稿をプロフィール上部に表示する用途)
  // ids で渡された順序をそのまま維持して返す
  if (scope === "ids") {
    const idsParam = searchParams.get("ids") || "";
    const ids = idsParam.split(",").map((s) => s.trim()).filter(Boolean);
    if (ids.length === 0) return NextResponse.json([]);
    const found = await prisma.post.findMany({ where: { id: { in: ids } }, include: postInclude });
    const byId = new Map(found.map((p) => [p.id, p]));
    const ordered = ids.map((id) => byId.get(id)).filter((p): p is typeof found[number] => !!p);
    return NextResponse.json(ordered.map((p) => shape(p)));
  }

  // 自分がいいねした投稿の一覧
  if (scope === "likes") {
    if (!userId) return NextResponse.json([]);
    const likeReactions = await prisma.postReaction.findMany({
      where: { userId, emoji: "❤️" },
      orderBy: { createdAt: "desc" },
      take: 50,
      include: { post: { include: postInclude } },
    });
    const posts = likeReactions.filter((r) => r.post).map((r) => shape(r.post));
    return NextResponse.json(posts);
  }

  let where: any = { parentId: null };
  if (scope === "following" && meId) {
    const follows = await prisma.follow.findMany({
      where: { followerId: meId },
      select: { followingId: true },
    });
    const ids = follows.map((f) => f.followingId);
    ids.push(meId);
    where.authorId = { in: ids };
  } else if (scope === "user" && userId) {
    where.authorId = userId;
  }

  // ミュート・ブロック中のユーザーの投稿を除外(自分/全体タイムラインのみ)
  if (meId && scope !== "user") {
    const [mutes, blocks, blockedBy] = await Promise.all([
      prisma.mute.findMany({ where: { muterId: meId }, select: { mutedId: true } }),
      prisma.block.findMany({ where: { blockerId: meId }, select: { blockedId: true } }),
      prisma.block.findMany({ where: { blockedId: meId }, select: { blockerId: true } }),
    ]);
    const excludeIds = [
      ...mutes.map((m) => m.mutedId),
      ...blocks.map((b) => b.blockedId),
      ...blockedBy.map((b) => b.blockerId),
    ];
    if (excludeIds.length > 0) {
      where.authorId = where.authorId
        ? { in: (where.authorId.in || []).filter((id: string) => !excludeIds.includes(id)) }
        : { notIn: excludeIds };
    }
  }

  // プロフィールの「投稿」タブ: 自分の投稿 + リポストをまとめて新着順に表示する
  if (scope === "user" && userId) {
    const [authored, reposts, reposter] = await Promise.all([
      prisma.post.findMany({ where, orderBy: { createdAt: "desc" }, take: 50, include: postInclude }),
      prisma.repost.findMany({
        where: { userId },
        orderBy: { createdAt: "desc" },
        take: 50,
        include: { post: { include: postInclude } },
      }),
      prisma.user.findUnique({ where: { id: userId }, select: authorSelect }),
    ]);

    const authoredShaped = authored.map((p) => ({ ...shape(p), _sortAt: p.createdAt }));
    const repostShaped = reposts
      .filter((r) => r.post)
      .map((r) => ({
        ...shape(r.post, { repostedBy: reposter, repostId: r.id }),
        _sortAt: r.createdAt,
      }));

    const merged = [...authoredShaped, ...repostShaped]
      .sort((a, b) => new Date(b._sortAt).getTime() - new Date(a._sortAt).getTime())
      .slice(0, 50)
      .map(({ _sortAt, ...rest }) => rest);

    return NextResponse.json(merged);
  }

  const posts = await prisma.post.findMany({
    where,
    orderBy: { createdAt: "desc" },
    take: 50,
    include: postInclude,
  });

  return NextResponse.json(posts.map((p) => shape(p)));
}

// 新規投稿
export async function POST(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });

  // スパム対策: 30秒間に10件まで
  if (isRateLimited(`post:${session.user.id}`, 10, 30_000)) {
    return NextResponse.json({ error: "投稿の間隔が短すぎます。少し時間をおいてお試しください" }, { status: 429 });
  }

  const body = await req.json();
  const content = String(body.content || "").slice(0, 500);
  if (!content.trim() && !(body.images?.length)) return NextResponse.json({ error: "内容が空です" }, { status: 400 });

  const images: string[] = Array.isArray(body.images) ? body.images.slice(0, 4) : [];

  const post = await prisma.post.create({
    data: {
      content,
      imageUrl: images[0] || body.imageUrl || null,
      images,
      authorId: session.user.id,
      parentId: body.parentId || null,
    },
    include: {
      author: { select: authorSelect },
      _count: { select: { reposts: true, replies: true } },
    },
  });

  // 返信の場合: 元投稿の作者に通知
  if (body.parentId) {
    const parent = await prisma.post.findUnique({ where: { id: body.parentId }, select: { authorId: true } });
    if (parent && parent.authorId !== session.user.id && (await shouldNotify(parent.authorId, "comment"))) {
      await prisma.notification.create({
        data: { type: "comment", recipientId: parent.authorId, actorId: session.user.id, entityId: post.id },
      });
    }
  }

  // @メンション通知
  const mentionedUsernames = extractMentions(content);
  if (mentionedUsernames.length > 0) {
    const mentionedUsers = await prisma.user.findMany({
      where: { username: { in: mentionedUsernames }, id: { not: session.user.id } },
      select: { id: true },
    });
    const targets = await filterNotifiable(mentionedUsers.map((u) => u.id), "mention");
    if (targets.length > 0) {
      await prisma.notification.createMany({
        data: targets.map((id) => ({
          type: "mention",
          recipientId: id,
          actorId: session.user.id,
          entityId: post.id,
        })),
      });
    }
  }

  return NextResponse.json({ ...post, reactions: [], liked: false, reposted: false });
}
