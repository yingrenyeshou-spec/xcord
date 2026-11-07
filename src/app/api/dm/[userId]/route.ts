import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { dmCreateSchema } from "@/lib/validation";
import { prismaErrorResponse } from "@/lib/apiErrors";
import { pushDmMessage, pushUnreadChanged } from "@/lib/realtimeNotify";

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

export async function GET(_: Request, context: { params: Promise<{ userId: string }> }) {
  const params = await context.params;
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

  const marked = await prisma.directMessage.updateMany({
    where: { senderId: other, receiverId: me, read: false },
    data: { read: true },
  });
  // 既読にした分、自分の全端末のバッジを更新させる
  if (marked.count > 0) pushUnreadChanged([me], { kind: "dm", partnerId: other });

  return NextResponse.json(messages);
}

export async function POST(req: Request, context: { params: Promise<{ userId: string }> }) {
  const params = await context.params;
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

  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
  if (isRateLimited(`dm:user:${session.user.id}`, 10, 10_000) || isRateLimited(`dm:ip:${ip}`, 30, 10_000)) {
    return NextResponse.json({ error: "メッセージの送信間隔が短すぎます" }, { status: 429 });
  }

  const parsed = dmCreateSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "入力内容が不正です" }, { status: 400 });
  const body = parsed.data;
  const content = body.content;
  const images = body.images;
  const replyToId = body.replyToId || null;
  if (!content.trim() && images.length === 0 && !body.imageUrl) return NextResponse.json({ error: "内容が空です" }, { status: 400 });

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

  try {
    const dm = await prisma.$transaction(async (tx) =>
      tx.directMessage.create({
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
      })
    );

    pushDmMessage({ ...dm, reactions: [] });
    return NextResponse.json({ ...dm, reactions: [] });
  } catch (error) {
    return prismaErrorResponse(error, "dm.create");
  }
}
