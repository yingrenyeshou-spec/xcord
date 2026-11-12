import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

export async function GET(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const me = session.user.id;
  // 絞り込み: ?type=mention,like のようにカンマ区切りで種類を指定、
  // ?unread=1 で未読のみ。グループ化・並び替えの後に適用する。
  const { searchParams } = new URL(req.url);
  const typeParam = searchParams.get("type");
  const unreadOnly = searchParams.get("unread") === "1";
  const types = typeParam
    ? new Set(typeParam.split(",").map((t) => t.trim()).filter(Boolean))
    : null;

  const notifs = await prisma.notification.findMany({
    where: { recipientId: me },
    orderBy: { createdAt: "desc" },
    take: 200,
    include: {
      actor: {
        select: {
          id: true,
          username: true,
          displayName: true,
          avatarUrl: true,
          isPrivate: true,
          isVerified: true,
          isAdmin: true,
        },
      },
    },
  });

  // 投稿系の通知は、元ツイート削除 or いいね/リポスト取り消し済みなら除外する
  const POST_LINKED_TYPES = new Set(["like", "reaction", "repost", "mention", "post"]);
  const postLinked = notifs.filter((n) => POST_LINKED_TYPES.has(n.type) && n.entityId);
  const entityIds = Array.from(new Set(postLinked.map((n) => n.entityId as string)));

  type NotificationPost = { id: string; authorId: string; quotePostId: string | null };
  const existingPosts: NotificationPost[] = entityIds.length
    ? await prisma.post.findMany({
        where: { id: { in: entityIds } },
        select: { id: true, authorId: true, quotePostId: true },
      })
    : [];
  const postById = new Map<string, NotificationPost>(existingPosts.map((p) => [p.id, p]));

  const likeReactionNotifs = postLinked.filter((n) => (n.type === "like" || n.type === "reaction") && n.actorId);
  const reactionRows = likeReactionNotifs.length
    ? await prisma.postReaction.findMany({
        where: {
          postId: { in: Array.from(new Set(likeReactionNotifs.map((n) => n.entityId as string))) },
          userId: { in: Array.from(new Set(likeReactionNotifs.map((n) => n.actorId as string))) },
        },
        select: { userId: true, postId: true, emoji: true },
      })
    : [];
  const heartSet = new Set(reactionRows.filter((r) => r.emoji === "❤️").map((r) => `${r.userId}:${r.postId}`));
  const otherReactionSet = new Set(reactionRows.filter((r) => r.emoji !== "❤️").map((r) => `${r.userId}:${r.postId}`));

  const repostNotifs = postLinked.filter((n) => n.type === "repost" && n.actorId);
  const repostRows = repostNotifs.length
    ? await prisma.repost.findMany({
        where: {
          postId: { in: Array.from(new Set(repostNotifs.map((n) => n.entityId as string))) },
          userId: { in: Array.from(new Set(repostNotifs.map((n) => n.actorId as string))) },
        },
        select: { userId: true, postId: true },
      })
    : [];
  const repostSet = new Set(repostRows.map((r) => `${r.userId}:${r.postId}`));

  const staleIds: string[] = [];
  const liveNotifs = notifs.filter((n) => {
    if (!POST_LINKED_TYPES.has(n.type) || !n.entityId) return true;
    const post = postById.get(n.entityId);
    if (!post) {
      staleIds.push(n.id); // ツイートが削除されている
      return false;
    }
    if (n.type === "like" && n.actorId && !heartSet.has(`${n.actorId}:${n.entityId}`)) {
      staleIds.push(n.id); // いいねが取り消されている
      return false;
    }
    if (n.type === "reaction" && n.actorId && !otherReactionSet.has(`${n.actorId}:${n.entityId}`)) {
      staleIds.push(n.id); // リアクションが取り消されている
      return false;
    }
    if (n.type === "repost" && n.actorId) {
      const reposted = repostSet.has(`${n.actorId}:${n.entityId}`);
      const isQuotePost = post.authorId === n.actorId && !!post.quotePostId; // 引用リポストは投稿自体が生きていればOK
      if (!reposted && !isQuotePost) {
        staleIds.push(n.id); // リポストが取り消されている
        return false;
      }
    }
    return true;
  });

  if (staleIds.length > 0) {
    prisma.notification.deleteMany({ where: { id: { in: staleIds } } }).catch(() => {});
  }

  const replyGroups = await prisma.postReplyNotifState.findMany({
    where: { userId: me },
    orderBy: { lastSeenAt: "desc" },
    include: {
      post: {
        select: {
          id: true,
          content: true,
          createdAt: true,
          author: {
            select: {
              id: true,
              username: true,
              displayName: true,
              avatarUrl: true,
              isPrivate: true,
              isVerified: true,
              isAdmin: true,
            },
          },
        },
      },
    },
  });

  // postReplyNotifState は lastActorName (文字列)しか持っておらず、これまで
  // 通知一覧では最後にリプライしたユーザーのアイコン・認証マークが表示できていなかった
  // (Xcordアカウントの返信通知でアイコン・認証マークが出ない不具合の原因)。
  // lastActorId から実際のユーザー情報をまとめて引いて補完する。
  const replyActorIds = Array.from(
    new Set(replyGroups.map((r) => r.lastActorId).filter((id): id is string => !!id))
  );
  const replyActors = replyActorIds.length
    ? await prisma.user.findMany({
        where: { id: { in: replyActorIds } },
        select: {
          id: true,
          username: true,
          displayName: true,
          avatarUrl: true,
          isPrivate: true,
          isVerified: true,
          isAdmin: true,
        },
      })
    : [];
  const replyActorById = new Map(replyActors.map((a) => [a.id, a]));

  const groups: any[] = [];
  const groupIndex = new Map<string, number>();

  for (const n of liveNotifs) {
    const groupable = n.type === "like" || n.type === "reaction";
    if (n.type === "comment") continue;
    const key = groupable ? `${n.type}:${n.entityId}` : null;
    if (key && groupIndex.has(key)) {
      const g = groups[groupIndex.get(key)!];
      g.actors.push(n.actor);
      g.count += 1;
      if (!n.read) g.read = false;
      continue;
    }
    const g = { ...n, actors: [n.actor], count: 1, _kind: n.type === "mention" ? "mention" : n.type };
    groups.push(g);
    if (key) groupIndex.set(key, groups.length - 1);
  }

  for (const r of replyGroups) {
    const fullActor = r.lastActorId ? replyActorById.get(r.lastActorId) : null;
    const actor = fullActor || (r.lastActorName ? { displayName: r.lastActorName } : null);
    groups.push({
      _kind: "reply-group",
      type: "comment",
      recipientId: me,
      entityId: r.postId,
      post: r.post,
      preview: r.post?.content ? r.post.content.slice(0, 140) : null,
      actors: actor ? [actor] : [],
      count: r.count,
      lastSeenAt: r.lastSeenAt,
      read: r.read,
      createdAt: r.lastSeenAt,
    });
  }

  groups.sort((a, b) => {
    const ta = new Date(a.lastSeenAt || a.createdAt).getTime();
    const tb = new Date(b.lastSeenAt || b.createdAt).getTime();
    return tb - ta;
  });

  let out = groups;
  if (types) out = out.filter((g: any) => types.has(g.type));
  if (unreadOnly) out = out.filter((g: any) => !g.read);
  return NextResponse.json(out.slice(0, 100));
}

export async function PATCH() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  await prisma.notification.updateMany({
    where: { recipientId: session.user.id, read: false },
    data: { read: true },
  });
  await prisma.postReplyNotifState.updateMany({
    where: { userId: session.user.id, read: false },
    data: { read: true },
  });
  return NextResponse.json({ ok: true });
}
