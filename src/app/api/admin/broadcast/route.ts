import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

export async function POST(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id || !session.user.isAdmin) return NextResponse.json({ error: "権限なし" }, { status: 403 });

  const body = await req.json().catch(() => ({}));
  const content = String(body.content || "").trim().slice(0, 500);
  if (!content) return NextResponse.json({ error: "内容が空です" }, { status: 400 });

  const post = await prisma.post.create({
    data: {
      authorId: session.user.id,
      content,
      isAnnouncement: true,
    },
    include: {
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
      _count: { select: { reposts: true, replies: true } },
    },
  });

  const recipients = await prisma.user.findMany({
    where: { id: { not: session.user.id } },
    select: { id: true },
  });

  if (recipients.length > 0) {
    await prisma.notification.createMany({
      data: recipients.map((u) => ({
        type: "announcement",
        recipientId: u.id,
        actorId: session.user.id,
        entityId: post.id,
      })),
    });
  }

  return NextResponse.json({ ...post, reactions: [], liked: false, reposted: false });
}
