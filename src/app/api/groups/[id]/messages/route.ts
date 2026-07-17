import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";

const userSelect = { id: true, username: true, displayName: true, avatarUrl: true } as const;
const replyInclude = {
  replyTo: {
    select: {
      id: true,
      content: true,
      images: true,
      sender: { select: userSelect },
    },
  },
} as const;

async function ensureMember(conversationId: string, userId: string) {
  const member = await prisma.groupMember.findUnique({ where: { conversationId_userId: { conversationId, userId } } });
  return !!member;
}

export async function GET(_: Request, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  if (!(await ensureMember(params.id, session.user.id))) {
    return NextResponse.json({ error: "このグループのメンバーではありません" }, { status: 403 });
  }
  const messages = await prisma.groupMessage.findMany({
    where: { conversationId: params.id },
    orderBy: { createdAt: "asc" },
    take: 200,
    include: { sender: { select: userSelect }, ...replyInclude },
  });
  return NextResponse.json(messages);
}

export async function POST(req: Request, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  if (!(await ensureMember(params.id, session.user.id))) {
    return NextResponse.json({ error: "このグループのメンバーではありません" }, { status: 403 });
  }

  if (isRateLimited(`group-msg:${session.user.id}`, 10, 10_000)) {
    return NextResponse.json({ error: "メッセージの送信間隔が短すぎます" }, { status: 429 });
  }

  const body = await req.json();
  const content = String(body.content || "").slice(0, 2000);
  const images: string[] = Array.isArray(body.images) ? body.images.slice(0, 4) : [];
  const replyToId = typeof body.replyToId === "string" ? body.replyToId : null;
  if (!content.trim() && images.length === 0) return NextResponse.json({ error: "内容が空です" }, { status: 400 });

  let safeReplyToId: string | null = null;
  if (replyToId) {
    const replyTarget = await prisma.groupMessage.findFirst({ where: { id: replyToId, conversationId: params.id } });
    if (!replyTarget) return NextResponse.json({ error: "返信先メッセージが見つかりません" }, { status: 400 });
    safeReplyToId = replyTarget.id;
  }

  const msg = await prisma.groupMessage.create({
    data: { conversationId: params.id, senderId: session.user.id, content, images, replyToId: safeReplyToId },
    include: { sender: { select: userSelect }, ...replyInclude },
  });
  return NextResponse.json(msg);
}
