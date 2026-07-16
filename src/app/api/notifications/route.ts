import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

export async function GET() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const notifs = await prisma.notification.findMany({
    where: { recipientId: session.user.id },
    orderBy: { createdAt: "desc" },
    take: 200,
    include: {
      actor: { select: { id: true, username: true, displayName: true, avatarUrl: true } },
    },
  });

  // いいね/リアクション通知は同じ投稿へのものをまとめて1件にする(通知が埋もれないように)
  const groups: any[] = [];
  const groupIndex = new Map<string, number>();
  for (const n of notifs) {
    const groupable = n.type === "like" || n.type === "reaction";
    const key = groupable ? `${n.type}:${n.entityId}` : null;
    if (key && groupIndex.has(key)) {
      const g = groups[groupIndex.get(key)!];
      g.actors.push(n.actor);
      g.count += 1;
      if (!n.read) g.read = false;
      continue;
    }
    const g = { ...n, actors: [n.actor], count: 1 };
    groups.push(g);
    if (key) groupIndex.set(key, groups.length - 1);
  }

  return NextResponse.json(groups.slice(0, 100));
}

export async function PATCH() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  await prisma.notification.updateMany({
    where: { recipientId: session.user.id, read: false },
    data: { read: true },
  });
  return NextResponse.json({ ok: true });
}
