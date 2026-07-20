import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";

const replyInclude = {
  replyTo: {
    select: {
      id: true,
      content: true,
      images: true,
      sender: { select: { id: true, username: true, displayName: true, avatarUrl: true } },
    },
  },
} as const;

export async function GET(_: Request, { params }: { params: { userId: string } }) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const me = session.user.id;
  const other = params.userId;

  const messages = await prisma.directMessage.findMany({
    where: {
      OR: [
        { senderId: me, receiverId: other },
        { senderId: other, receiverId: me },
      ],
    },
    orderBy: { createdAt: "asc" },
    take: 200,
    include: {
      sender: { select: { id: true, username: true, displayName: true, avatarUrl: true } },
      reactions: { select: { userId: true, emoji: true } },
      ...replyInclude,
    },
  });

  await prisma.directMessage.updateMany({
    where: { senderId: other, receiverId: me, read: false },
    data: { read: true },
  });

  return NextResponse.json(messages);
}

export async function POST(req: Request, { params }: { params: { userId: string } }) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });

  if (params.userId === session.user.id) {
    return NextResponse.json({ error: "自分自身にはDMを送信できません" }, { status: 400 });
  }

  const recipient = await prisma.user.findUnique({ where: { id: params.userId }, select: { id: true } });
  if (!recipient) {
    return NextResponse.json({ error: "送信先ユーザーが見つかりません" }, { status: 404 });
  }

  const block = await prisma.block.findFirst({
    where: {
      OR: [
        { blockerId: session.user.id, blockedId: params.userId },
        { blockerId: params.userId, blockedId: session.user.id },
      ],
    },
  });
  if (block) return NextResponse.json({ error: "ブロック関係のためDMを送信できません" }, { status: 403 });

  if (isRateLimited(`dm:${session.user.id}`, 10, 10_000)) {
    return NextResponse.json({ error: "メッセージの送信間隔が短すぎます" }, { status: 429 });
  }

  const body = await req.json();
  const content = String(body.content || "").slice(0, 2000);
  const images: string[] = Array.isArray(body.images) ? body.images.slice(0, 4) : [];
  const replyToId = typeof body.replyToId === "string" ? body.replyToId : null;
  if (!content.trim() && images.length === 0) return NextResponse.json({ error: "内容が空です" }, { status: 400 });

  let safeReplyToId: string | null = null;
  if (replyToId) {
    const replyTarget = await prisma.directMessage.findFirst({
      where: {
        id: replyToId,
        OR: [
          { senderId: session.user.id, receiverId: params.userId },
          { senderId: params.userId, receiverId: session.user.id },
        ],
      },
    });
    if (!replyTarget) return NextResponse.json({ error: "返信先メッセージが見つかりません" }, { status: 400 });
    safeReplyToId = replyTarget.id;
  }

  const dm = await prisma.directMessage.create({
    data: {
      senderId: session.user.id,
      receiverId: params.userId,
      content,
      imageUrl: images[0] || body.imageUrl || null,
      images,
      replyToId: safeReplyToId,
    },
    include: {
      sender: { select: { id: true, username: true, displayName: true, avatarUrl: true } },
      ...replyInclude,
    },
  });

  return NextResponse.json({ ...dm, reactions: [] });
}
