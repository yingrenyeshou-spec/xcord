import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { pushNotification, pushGroupMessage, pushUnreadChanged } from "@/lib/realtimeNotify";
import { extractMentions } from "@/lib/mentions";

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

export async function GET(_: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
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

export async function POST(req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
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

  // グループのメンバー全員(送信者以外)へプッシュ。ただし各メンバーの通知設定(すべて/メンションのみ/オフ)に従う。
  // 以前は Socket.IO の `group:send` がそのグループ画面を開いている人にしか届かず、
  // 開いていないメンバーは新着メッセージに一切気づけなかった。
  const conversation = await prisma.groupConversation.findUnique({
    where: { id: params.id },
    select: { name: true, members: { select: { userId: true, notifyLevel: true, user: { select: { username: true } } } } },
  });
  // グループDMには「全員へ通知」の特別な仕組みがないため、@everyone/@hereは通常のメンションと
  // 同一視しない(Discordのサーバーチャンネルと同じ扱いに揃える)
  const mentionedUsernames = new Set(extractMentions(content, { specialMentionsEnabled: true }));
  const recipients = (conversation?.members || []).filter((m) => m.userId !== session.user.id);
  await Promise.all(
    recipients
      .filter((m) => {
        if (m.notifyLevel === "none") return false;
        if (m.notifyLevel === "mentions") return mentionedUsernames.has(m.user.username.toLowerCase());
        return true; // "all"(デフォルト)
      })
      .map((m) =>
        pushNotification({
          recipientId: m.userId,
          type: "group_message",
          actorId: session.user.id,
          entityId: params.id,
          contextLabel: conversation?.name || "グループ",
          preview: content ? content.slice(0, 140) : null,
        })
      )
  );

  pushGroupMessage(params.id, msg);
  // 通知設定に関わらず、メンバー全員の未読バッジを更新させる(通知のON/OFFと未読数は別物)
  pushUnreadChanged(recipients.map((m) => m.userId), { kind: "group", conversationId: params.id });
  return NextResponse.json(msg);
}
