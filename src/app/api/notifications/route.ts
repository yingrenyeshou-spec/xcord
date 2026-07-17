import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

export async function GET() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const me = session.user.id;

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

  const groups: any[] = [];
  const groupIndex = new Map<string, number>();

  for (const n of notifs) {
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
    groups.push({
      _kind: "reply-group",
      type: "comment",
      recipientId: me,
      entityId: r.postId,
      post: r.post,
      preview: r.post?.content ? r.post.content.slice(0, 140) : null,
      actors: r.lastActorName ? [{ displayName: r.lastActorName }] : [],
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

  return NextResponse.json(groups.slice(0, 100));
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
