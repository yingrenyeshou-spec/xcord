import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { extractMentions } from "@/lib/mentions";
import { isRateLimited } from "@/lib/rateLimit";
import { filterNotifiable } from "@/lib/notifyPrefs";

async function ensureMember(channelId: string, userId: string) {
  const channel = await prisma.channel.findUnique({ where: { id: channelId }, select: { serverId: true } });
  if (!channel) return { ok: false as const };
  const member = await prisma.serverMember.findUnique({
    where: { userId_serverId: { userId, serverId: channel.serverId } },
  });
  return { ok: !!member, serverId: channel.serverId };
}

export async function GET(req: Request, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const access = await ensureMember(params.id, session.user.id);
  if (!access.ok) return NextResponse.json({ error: "このチャンネルへのアクセス権がありません" }, { status: 403 });

  const { searchParams } = new URL(req.url);
  const q = searchParams.get("q")?.trim();

  const messages = await prisma.channelMessage.findMany({
    where: { channelId: params.id, ...(q ? { content: { contains: q, mode: "insensitive" } } : {}) },
    orderBy: { createdAt: q ? "desc" : "asc" },
    take: q ? 50 : 200,
    include: {
      user: { select: { id: true, username: true, displayName: true, avatarUrl: true } },
      reactions: { select: { userId: true, emoji: true } },
    },
  });
  return NextResponse.json(messages);
}

export async function POST(req: Request, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const access = await ensureMember(params.id, session.user.id);
  if (!access.ok) return NextResponse.json({ error: "このチャンネルへのアクセス権がありません" }, { status: 403 });

  if (isRateLimited(`channel-msg:${session.user.id}`, 8, 10_000)) {
    return NextResponse.json({ error: "メッセージの送信間隔が短すぎます" }, { status: 429 });
  }

  const body = await req.json();
  const content = String(body.content || "").slice(0, 2000);
  const images: string[] = Array.isArray(body.images) ? body.images.slice(0, 4) : [];
  if (!content.trim() && images.length === 0) return NextResponse.json({ error: "内容が空" }, { status: 400 });
  const msg = await prisma.channelMessage.create({
    data: {
      content,
      imageUrl: images[0] || body.imageUrl || null,
      images,
      channelId: params.id,
      userId: session.user.id,
    },
    include: {
      user: { select: { id: true, username: true, displayName: true, avatarUrl: true } },
      channel: { select: { name: true, server: { select: { id: true, name: true } } } },
    },
  });

  // @メンションされたユーザーへの通知 + そのチャンネル単位のメンション集約(MentionReadState)を同じチャンネル内で1行に圧縮
  const contextLabel = `${msg.channel.server.name} ・ #${msg.channel.name}`;
  const preview = content.slice(0, 80);
  const mentioned = extractMentions(content);
  let mentionedTargets: { id: string }[] = [];
  if (mentioned.length > 0) {
    const users = await prisma.user.findMany({ where: { username: { in: mentioned } }, select: { id: true } });
    const candidateIds = users.filter((u) => u.id !== session.user.id).map((u) => u.id);
    const notifiableIds = await filterNotifiable(candidateIds, "mention");
    mentionedTargets = notifiableIds.map((id) => ({ id }));
    if (mentionedTargets.length > 0) {
      await prisma.notification.createMany({
        data: mentionedTargets.map((u) => ({
          type: "mention",
          recipientId: u.id,
          actorId: session.user.id,
          entityId: params.id,
          serverId: access.serverId,
          contextLabel,
          preview,
        })),
      });
      // チャンネル単位で「あなた宛のメンション件数」を集約(同じチャンネルへの新たなメンションは1行に圧縮)
      await Promise.all(
        mentionedTargets.map((u) =>
          prisma.mentionReadState.upsert({
            where: { userId_channelId: { userId: u.id, channelId: params.id } },
            update: { count: { increment: 1 }, read: false, lastSeenAt: new Date(), serverId: access.serverId },
            create: { userId: u.id, channelId: params.id, serverId: access.serverId, count: 1, read: false, lastSeenAt: new Date() },
          })
        )
      );
    }
  }

  const { channel, ...msgOut } = msg;
  const result = { ...msgOut, reactions: [] as any[] };

  return NextResponse.json({
    ...result,
    _notif: {
      serverId: access.serverId,
      channelId: params.id,
      contextLabel,
      preview,
      recipients: mentionedTargets.map((u) => u.id),
    },
  });
}
