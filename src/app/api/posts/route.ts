import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { extractMentions } from "@/lib/mentions";
import { isRateLimited } from "@/lib/rateLimit";
import { filterNotifiable, shouldNotify } from "@/lib/notifyPrefs";
import { pushNotification, pushPost } from "@/lib/realtimeNotify";
import {
  buildVisibilityWhere,
  canViewPost,
  getCloseFriendOwnerIds,
  getFollowingIds,
  normalizeVisibility,
} from "@/lib/visibility";
import { shapePoll } from "@/lib/pollTypes";
import { postCreateSchema } from "@/lib/validation";
import { prismaErrorResponse } from "@/lib/apiErrors";
import { maybeGenerateAiPostReply } from "@/lib/aiPostReply";

const authorSelect = {
  id: true,
  username: true,
  displayName: true,
  avatarUrl: true,
  isPrivate: true,
  isVerified: true,
  isAdmin: true,
} as const;

function canViewPrivateAccount({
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

function shapePost(
  p: any,
  meId: string | undefined,
  isAdmin: boolean | undefined,
  allowedAuthorIds: Set<string>,
  closeFriendOwnerIds: Set<string>,
  bookmarkedIds: Set<string> = new Set<string>()
) {
  const canViewQuotedByAccount = p.quotePost
    ? canViewPrivateAccount({
        meId,
        isAdmin,
        authorId: p.quotePost.authorId,
        authorPrivate: p.quotePost.author?.isPrivate,
        allowedAuthorIds,
      })
    : false;

  const canViewQuotedByVisibility = p.quotePost
    ? canViewPost({
        meId,
        isAdmin,
        authorId: p.quotePost.authorId,
        visibility: p.quotePost.visibility,
        followingIds: allowedAuthorIds,
        closeFriendOwnerIds,
      })
    : false;

  const canViewQuoted = canViewQuotedByAccount && canViewQuotedByVisibility;

  return {
    ...p,
    liked: (p.reactions || []).some((r: any) => r.emoji === "❤️" && r.userId === meId),
    reposted: (p.reposts && p.reposts.length > 0) || false,
    bookmarked: bookmarkedIds.has(p.id),
    quotePost: canViewQuoted ? p.quotePost : null,
    poll: p.poll ? shapePoll(p.poll, meId) : null,
  };
}

async function getBookmarkedIds(meId?: string) {
  if (!meId) return new Set<string>();
  const bookmarks = await prisma.bookmark.findMany({ where: { userId: meId }, select: { postId: true } });
  return new Set<string>(bookmarks.map((b) => b.postId));
}

const postInclude = {
  author: { select: authorSelect },
  _count: { select: { reposts: true, replies: true } },
  reactions: { select: { userId: true, emoji: true } },
  poll: { include: { options: true, votes: true } },
  quotePost: {
    select: {
      id: true,
      content: true,
      images: true,
      imageUrl: true,
      createdAt: true,
      authorId: true,
      isAnnouncement: true,
      visibility: true,
      author: { select: authorSelect },
    },
  },
} as const;

export async function GET(req: Request) {
  const session = await getServerSession(authOptions);
  const { searchParams } = new URL(req.url);
  const scope = searchParams.get("scope") || "all";
  const userId = searchParams.get("userId");
  const cursorParam = searchParams.get("cursor");
  const cursorDate = cursorParam && !Number.isNaN(Date.parse(cursorParam)) ? new Date(cursorParam) : null;
  const meId = session?.user?.id;
  const isAdmin = !!session?.user?.isAdmin;
  const [allowedAuthorIds, closeFriendOwnerIds, bookmarkedIds] = await Promise.all([
    getFollowingIds(meId),
    getCloseFriendOwnerIds(meId),
    getBookmarkedIds(meId),
  ]);

  const includeWithMe = {
    ...postInclude,
    reposts: meId ? { where: { userId: meId }, select: { id: true } } : false,
  } as const;

  // 鍵アカ判定
  const privateAccountFilter = isAdmin
    ? {}
    : {
        OR: [
          { author: { isPrivate: false } },
          ...(meId ? [{ authorId: meId }] : []),
          ...(allowedAuthorIds.size > 0 ? [{ authorId: { in: Array.from(allowedAuthorIds) } }] : []),
        ],
      };

  // 公開範囲(visibility)判定
  const visibilityWhere = buildVisibilityWhere({
    meId,
    isAdmin,
    followingIds: allowedAuthorIds,
    closeFriendOwnerIds,
  });

  const visibleRootFilter =
    isAdmin ? {} : { AND: [privateAccountFilter, visibilityWhere] };

  const shape = (p: any) => shapePost(p, meId, isAdmin, allowedAuthorIds, closeFriendOwnerIds, bookmarkedIds);

  if (scope === "search") {
    const q = (searchParams.get("q") || "").trim();
    if (!q) return NextResponse.json([]);
    const [mutes, blocks, blockedBy] = meId
      ? await Promise.all([
          prisma.mute.findMany({ where: { muterId: meId }, select: { mutedId: true } }),
          prisma.block.findMany({ where: { blockerId: meId }, select: { blockedId: true } }),
          prisma.block.findMany({ where: { blockedId: meId }, select: { blockerId: true } }),
        ])
      : [[], [], []];
    const excludeIds = [
      ...mutes.map((m: any) => m.mutedId),
      ...blocks.map((b: any) => b.blockedId),
      ...blockedBy.map((b: any) => b.blockerId),
    ];
    const found = await prisma.post.findMany({
      where: {
        content: { contains: q, mode: "insensitive" },
        ...visibleRootFilter,
        ...(excludeIds.length > 0 ? { authorId: { notIn: excludeIds } } : {}),
      },
      orderBy: { createdAt: "desc" },
      take: 50,
      include: includeWithMe,
    });
    return NextResponse.json(found.map(shape));
  }

  if (scope === "hashtag") {
    const tag = (searchParams.get("tag") || "").trim().replace(/^#/, "").toLowerCase();
    if (!tag) return NextResponse.json([]);
    const [mutes, blocks, blockedBy] = meId
      ? await Promise.all([
          prisma.mute.findMany({ where: { muterId: meId }, select: { mutedId: true } }),
          prisma.block.findMany({ where: { blockerId: meId }, select: { blockedId: true } }),
          prisma.block.findMany({ where: { blockedId: meId }, select: { blockerId: true } }),
        ])
      : [[], [], []];
    const excludeIds = [
      ...mutes.map((m: any) => m.mutedId),
      ...blocks.map((b: any) => b.blockedId),
      ...blockedBy.map((b: any) => b.blockerId),
    ];
    const found = await prisma.post.findMany({
      where: {
        content: { contains: `#${tag}`, mode: "insensitive" },
        ...visibleRootFilter,
        ...(excludeIds.length > 0 ? { authorId: { notIn: excludeIds } } : {}),
      },
      orderBy: { createdAt: "desc" },
      take: 50,
      include: includeWithMe,
    });
    const tagRe = new RegExp(`#${tag}(?![\\p{L}\\p{N}_])`, "iu");
    const filtered = found.filter((p) => tagRe.test(p.content));
    return NextResponse.json(filtered.map(shape));
  }

  if (scope === "ids") {
    const idsParam = searchParams.get("ids") || "";
    const ids = idsParam.split(",").map((s) => s.trim()).filter(Boolean);
    if (ids.length === 0) return NextResponse.json([]);
    const found = await prisma.post.findMany({ where: { id: { in: ids }, ...visibleRootFilter }, include: includeWithMe });
    const byId = new Map(found.map((p) => [p.id, p]));
    const ordered = ids.map((id) => byId.get(id)).filter((p): p is typeof found[number] => !!p);
    return NextResponse.json(ordered.map(shape));
  }

  if (scope === "replies") {
    if (!userId) return NextResponse.json([]);
    const target = await prisma.user.findUnique({ where: { id: userId }, select: { isPrivate: true } });
    if (!target) return NextResponse.json([]);
    const canView = canViewPrivateAccount({ meId, isAdmin, authorId: userId, authorPrivate: target.isPrivate, allowedAuthorIds });
    if (!canView) return NextResponse.json([]);
    const replies = await prisma.post.findMany({
      where: { authorId: userId, parentId: { not: null }, ...visibilityWhere },
      orderBy: { createdAt: "desc" },
      take: 50,
      include: {
        ...includeWithMe,
        parent: { select: { id: true, author: { select: authorSelect } } },
      },
    });
    const shaped = replies.map((p: any) => ({
      ...shape(p),
      replyToUsername: p.parent?.author?.username,
    }));
    return NextResponse.json(shaped);
  }

  if (scope === "bookmarks") {
    if (!meId) return NextResponse.json({ error: "未認証" }, { status: 401 });
    const bookmarks = await prisma.bookmark.findMany({
      where: { userId: meId },
      orderBy: { createdAt: "desc" },
      take: 50,
      include: { post: { include: includeWithMe } },
    });
    const posts = bookmarks
      .filter((b) => b.post)
      .map((b) => b.post)
      .filter((p) => canViewPrivateAccount({ meId, isAdmin, authorId: p.authorId, authorPrivate: p.author?.isPrivate, allowedAuthorIds }))
      .filter((p) =>
        canViewPost({
          meId,
          isAdmin,
          authorId: p.authorId,
          visibility: (p as any).visibility,
          followingIds: allowedAuthorIds,
          closeFriendOwnerIds,
        })
      )
      .map(shape);
    return NextResponse.json(posts);
  }

  if (scope === "likes") {
    if (!userId) return NextResponse.json([]);
    const likeReactions = await prisma.postReaction.findMany({
      where: { userId, emoji: "❤️" },
      orderBy: { createdAt: "desc" },
      take: 50,
      include: { post: { include: includeWithMe } },
    });
    const posts = likeReactions
      .filter((r) => r.post)
      .map((r) => r.post)
      .filter((p) => canViewPrivateAccount({ meId, isAdmin, authorId: p.authorId, authorPrivate: p.author?.isPrivate, allowedAuthorIds }))
      .filter((p) =>
        canViewPost({
          meId,
          isAdmin,
          authorId: p.authorId,
          visibility: (p as any).visibility,
          followingIds: allowedAuthorIds,
          closeFriendOwnerIds,
        })
      )
      .map(shape);
    return NextResponse.json(posts);
  }

  let where: any = { parentId: null, ...visibleRootFilter };
  if (scope === "following" && meId) {
    const follows = await prisma.follow.findMany({
      where: { followerId: meId },
      select: { followingId: true },
    });
    const ids = follows.map((f) => f.followingId);
    ids.push(meId);
    where.authorId = { in: ids };
  } else if (scope === "close" && meId) {
    // 「親しい友達」タイムライン: 自分が誰かから親しい友達に指定されていて、
    // かつその相手が visibility=close で書いた投稿を優先表示
    const closeAuthors = Array.from(closeFriendOwnerIds);
    where.authorId = { in: closeAuthors.length ? closeAuthors : ["__none__"] };
    where.visibility = "close";
  } else if (scope === "user" && userId) {
    const target = await prisma.user.findUnique({ where: { id: userId }, select: { isPrivate: true } });
    if (!target) return NextResponse.json([]);
    const canView = canViewPrivateAccount({ meId, isAdmin, authorId: userId, authorPrivate: target.isPrivate, allowedAuthorIds });
    if (!canView) return NextResponse.json([]);
    where.authorId = userId;
  }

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

  if (scope === "user" && userId) {
    const [authored, reposts, reposter] = await Promise.all([
      prisma.post.findMany({ where, orderBy: { createdAt: "desc" }, take: 50, include: includeWithMe }),
      prisma.repost.findMany({
        where: { userId },
        orderBy: { createdAt: "desc" },
        take: 50,
        include: { post: { include: includeWithMe } },
      }),
      prisma.user.findUnique({ where: { id: userId }, select: authorSelect }),
    ]);

    const authoredShaped = authored.map((p) => ({ ...shape(p), _sortAt: p.createdAt }));
    const repostShaped = reposts
      .filter((r) => r.post)
      .filter((r) => canViewPrivateAccount({ meId, isAdmin, authorId: r.post.authorId, authorPrivate: r.post.author?.isPrivate, allowedAuthorIds }))
      .filter((r) =>
        canViewPost({
          meId,
          isAdmin,
          authorId: r.post.authorId,
          visibility: (r.post as any).visibility,
          followingIds: allowedAuthorIds,
          closeFriendOwnerIds,
        })
      )
      .map((r) => ({
        ...shape(r.post),
        repostedBy: reposter,
        repostId: r.id,
        _sortAt: r.createdAt,
      }));

    const merged = [...authoredShaped, ...repostShaped]
      .sort((a, b) => new Date(b._sortAt).getTime() - new Date(a._sortAt).getTime())
      .slice(0, 50)
      .map(({ _sortAt, ...rest }) => rest);

    return NextResponse.json(merged);
  }

  if (cursorDate) {
    where.createdAt = { lt: cursorDate };
  }

  const posts = await prisma.post.findMany({
    where,
    orderBy: { createdAt: "desc" },
    take: 120,
    include: includeWithMe,
  });

  const announcementBoostCutoff = Date.now() - 60 * 60 * 1000;
  const sortedPosts = posts
    .map((p) => {
      const createdAtMs = new Date(p.createdAt).getTime();
      return {
        post: p,
        createdAtMs,
        announcementBoost: p.isAnnouncement && createdAtMs >= announcementBoostCutoff ? 1 : 0,
      };
    })
    .sort((a, b) => b.announcementBoost - a.announcementBoost || b.createdAtMs - a.createdAtMs)
    .slice(0, 50)
    .map(({ post }) => post);

  return NextResponse.json(sortedPosts.map(shape));
}

export async function POST(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });

  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
  if (isRateLimited(`post:user:${session.user.id}`, 10, 30_000) || isRateLimited(`post:ip:${ip}`, 30, 30_000)) {
    return NextResponse.json({ error: "投稿の間隔が短すぎます。少し時間をおいてお試しください" }, { status: 429 });
  }

  const parsed = postCreateSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "入力内容が不正です" }, { status: 400 });
  const body = parsed.data;
  const content = body.content;
  const aiAnswer = body.aiAnswer || null;
  const images = body.images;
  const quotePostId = body.quotePostId || null;
  const quoteMode = body.quoteMode;
  const isAnnouncement = !!body.isAnnouncement && !!session.user.isAdmin;
  const visibility = normalizeVisibility(body.visibility);
  const consumeDraftId = body.consumeDraftId || null;

  // 投票データ (投稿と同時に作成する)
  // { question, options: string[], durationHours, multiSelect }
  const pollInput = body.poll && typeof body.poll === "object" ? body.poll : null;
  let pollCreate: any = null;
  if (pollInput) {
    const options = Array.isArray(pollInput.options)
      ? pollInput.options.map((s: any) => String(s || "").trim()).filter(Boolean).slice(0, 4)
      : [];
    const durationHours = Math.min(168, Math.max(1, Number(pollInput.durationHours) || 24));
    const multiSelect = !!pollInput.multiSelect;
    const question = String(pollInput.question || "").slice(0, 140);
    if (options.length < 2) {
      return NextResponse.json({ error: "投票には少なくとも2つの選択肢が必要です" }, { status: 400 });
    }
    if (new Set(options.map((o: string) => o.toLowerCase())).size !== options.length) {
      return NextResponse.json({ error: "選択肢が重複しています" }, { status: 400 });
    }
    pollCreate = {
      question,
      multiSelect,
      closesAt: new Date(Date.now() + durationHours * 60 * 60 * 1000),
      options: {
        create: options.map((label: string, i: number) => ({ label: label.slice(0, 60), position: i })),
      },
    };
  }

  if (!content.trim() && !aiAnswer && images.length === 0 && !quotePostId && !pollCreate) {
    return NextResponse.json({ error: "内容が空です" }, { status: 400 });
  }

  const [followingIdsForWrite, closeFriendOwnerIdsForWrite] = await Promise.all([
    getFollowingIds(session.user.id),
    getCloseFriendOwnerIds(session.user.id),
  ]);

  if (body.parentId) {
    const parent = await prisma.post.findUnique({
      where: { id: body.parentId },
      include: { author: { select: { id: true, isPrivate: true } } },
    });
    if (!parent) return NextResponse.json({ error: "返信先の投稿が見つかりません" }, { status: 404 });
    const accountAllowed = canViewPrivateAccount({
      meId: session.user.id,
      isAdmin: !!session.user.isAdmin,
      authorId: parent.authorId,
      authorPrivate: parent.author.isPrivate,
      allowedAuthorIds: followingIdsForWrite,
    });
    const visibilityAllowed = canViewPost({
      meId: session.user.id,
      isAdmin: !!session.user.isAdmin,
      authorId: parent.authorId,
      visibility: parent.visibility,
      followingIds: followingIdsForWrite,
      closeFriendOwnerIds: closeFriendOwnerIdsForWrite,
    });
    if (!accountAllowed || !visibilityAllowed) {
      return NextResponse.json({ error: "この投稿に返信する権限がありません" }, { status: 403 });
    }
  }

  if (quotePostId) {
    const quoted = await prisma.post.findUnique({
      where: { id: quotePostId },
      include: { author: { select: { id: true, isPrivate: true } } },
    });
    if (!quoted) return NextResponse.json({ error: "引用元の投稿が見つかりません" }, { status: 404 });
    const quoteAccountAllowed = canViewPrivateAccount({
      meId: session.user.id,
      isAdmin: !!session.user.isAdmin,
      authorId: quoted.authorId,
      authorPrivate: quoted.author.isPrivate,
      allowedAuthorIds: followingIdsForWrite,
    });
    const quoteVisibilityAllowed = canViewPost({
      meId: session.user.id,
      isAdmin: !!session.user.isAdmin,
      authorId: quoted.authorId,
      visibility: quoted.visibility,
      followingIds: followingIdsForWrite,
      closeFriendOwnerIds: closeFriendOwnerIdsForWrite,
    });
    if (!quoteAccountAllowed || !quoteVisibilityAllowed || ["close", "self"].includes(quoted.visibility)) {
      return NextResponse.json({ error: "この投稿を引用する権限がありません" }, { status: 403 });
    }
  }

  try {
    const post = await prisma.$transaction(async (tx) => {
      const created = await tx.post.create({
    data: {
      content,
      aiAnswer,
      imageUrl: images[0] || body.imageUrl || null,
      images,
      authorId: session.user.id,
      parentId: body.parentId || null,
      quotePostId,
      quoteMode: quotePostId ? quoteMode : "none",
      isAnnouncement,
      visibility,
      ...(pollCreate ? { poll: { create: pollCreate } } : {}),
    },
    include: {
      author: { select: authorSelect },
      _count: { select: { reposts: true, replies: true } },
      poll: { include: { options: true, votes: true } },
      quotePost: {
        select: {
          id: true,
          content: true,
          images: true,
          imageUrl: true,
          createdAt: true,
          authorId: true,
          isAnnouncement: true,
          visibility: true,
          author: { select: authorSelect },
        },
      },
    },
      });

      if (consumeDraftId) {
        await tx.postDraft.deleteMany({ where: { id: consumeDraftId, userId: session.user.id } });
      }
      return created;
    });

  if (quotePostId) {
    const quoted = await prisma.post.findUnique({ where: { id: quotePostId }, select: { authorId: true } });
    if (quoted && quoted.authorId !== session.user.id && (await shouldNotify(quoted.authorId, "repost"))) {
      await prisma.notification.create({
        data: { type: "repost", recipientId: quoted.authorId, actorId: session.user.id, entityId: post.id },
      });
      await pushNotification({
        recipientId: quoted.authorId,
        type: "repost",
        actorId: session.user.id,
        entityId: post.id,
        preview: content ? content.slice(0, 140) : null,
      });
    }
  }

  if (body.parentId) {
    const parent = await prisma.post.findUnique({ where: { id: body.parentId }, select: { authorId: true, content: true } });
    if (parent && parent.authorId !== session.user.id && (await shouldNotify(parent.authorId, "comment"))) {
      await prisma.notification.create({
        data: { type: "comment", recipientId: parent.authorId, actorId: session.user.id, entityId: post.id },
      });
      await pushNotification({
        recipientId: parent.authorId,
        type: "comment",
        actorId: session.user.id,
        entityId: post.id,
        preview: content ? content.slice(0, 140) : null,
      });
      await prisma.postReplyNotifState.upsert({
        where: { userId_postId: { userId: parent.authorId, postId: body.parentId } },
        create: {
          userId: parent.authorId,
          postId: body.parentId,
          count: 1,
          lastActorId: session.user.id,
          lastActorName: post.author.displayName,
          read: false,
          lastSeenAt: new Date(),
        },
        update: {
          count: { increment: 1 },
          lastActorId: session.user.id,
          lastActorName: post.author.displayName,
          read: false,
          lastSeenAt: new Date(),
        },
      });
    }
  }

  // 親しい友達限定・自分だけ・下書きは投稿通知の対象外
  let notifySubscriberIds: string[] = [];
  if (!body.parentId && visibility === "public") {
    const subs = await prisma.postNotifySubscription.findMany({
      where: { targetId: session.user.id },
      select: { subscriberId: true },
    });
    if (subs.length > 0) {
      await prisma.notification.createMany({
        data: subs.map((s) => ({
          type: "post",
          recipientId: s.subscriberId,
          actorId: session.user.id,
          entityId: post.id,
          preview: content ? content.slice(0, 140) : null,
        })),
      });
      notifySubscriberIds = subs.map((s) => s.subscriberId);
      await Promise.all(
        notifySubscriberIds.map((id) =>
          pushNotification({
            recipientId: id,
            type: "post",
            actorId: session.user.id,
            entityId: post.id,
            preview: content ? content.slice(0, 140) : null,
          })
        )
      );
    }
  }

  // 投稿(ツイート)では @everyone / @here を「全員宛て通知」として特別扱いしない
  // (Discordのサーバーチャンネルとは違い、投稿のフォロワー全員に通知が飛ぶような
  // 仕組みは存在しないため、通常メンションと同じ土俵に乗せない)
  const mentionedUsernames = extractMentions(content, { specialMentionsEnabled: true });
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
      await Promise.all(
        targets.map((id) =>
          pushNotification({
            recipientId: id,
            type: "mention",
            actorId: session.user.id,
            entityId: post.id,
            preview: content ? content.slice(0, 140) : null,
          })
        )
      );
    }
  }

  // AI Studioの回答カードはすでにAI生成済みなので、自動AI返信の対象から外す。
  if (!aiAnswer) {
    maybeGenerateAiPostReply({
      id: post.id,
      content,
      parentId: body.parentId || null,
      quotePostId: quotePostId || null,
    }).catch((err) => {
      console.error("[maybeGenerateAiPostReply] failed", err);
    });
  }

  const result = {
    ...post,
    poll: (post as any).poll ? shapePoll((post as any).poll, session.user.id) : null,
    reactions: [],
    liked: false,
    reposted: false,
    bookmarked: false,
  };
  // タイムラインに載る新規投稿は、保存完了時点で全端末へ配信する。
  // 返信はスレッド専用なので、ホームの再読み込みを不要に発生させない。
  if (!body.parentId && visibility === "public") pushPost(result);
  return NextResponse.json({
    ...result,
    _notif: notifySubscriberIds.length
      ? { recipients: notifySubscriberIds, preview: content ? content.slice(0, 140) : null }
      : undefined,
  });
  } catch (error) {
    return prismaErrorResponse(error, "post.create");
  }
}
