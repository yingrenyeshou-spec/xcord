import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { canViewChannel, hasServerPermission } from "@/lib/permissions";
import { pushChannelMessage, pushUnreadChanged } from "@/lib/realtimeNotify";
import { getChannelAudience } from "@/lib/channelAudience";
import { checkVerificationLevel, findBlockedWord } from "@/lib/serverSafety";

// POST /api/channels/[id]/messages/[msgId]/forward  body: { channelId }
// メッセージを同じサーバー内の別チャンネルへ転送する（本文・添付を複写し、
// 転送元へのリンクを forwardedFromId に残す）。転送先のチャンネルでも
// 認証レベル・ブロックワード・送信間隔の制限がかかる（通常の送信と同じ）。
export async function POST(req: Request, context: { params: Promise<{ id: string; msgId: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const me = session.user.id;

  const body = await req.json().catch(() => ({}));
  const targetChannelId = typeof body.channelId === "string" ? body.channelId : "";
  if (!targetChannelId) return NextResponse.json({ error: "転送先が必要です" }, { status: 400 });

  const source = await prisma.channelMessage.findUnique({
    where: { id: params.msgId },
    include: { channel: { select: { id: true, serverId: true } } },
  });
  if (!source || source.channelId !== params.id) return NextResponse.json({ error: "メッセージが見つかりません" }, { status: 404 });
  if (source.isSystem) return NextResponse.json({ error: "システムメッセージは転送できません" }, { status: 400 });

  const target = await prisma.channel.findUnique({
    where: { id: targetChannelId },
    include: { server: { select: { id: true, ownerId: true, verificationLevel: true, blockedWords: true } } },
  });
  if (!target || target.serverId !== source.channel.serverId) {
    return NextResponse.json({ error: "転送先が見つかりません" }, { status: 404 });
  }

  // 送信元・転送先の両チャンネルを閲覧できること。
  for (const channelId of [params.id, targetChannelId]) {
    const channel = await prisma.channel.findUnique({
      where: { id: channelId },
      select: { isPrivate: true, allowedRoles: true, allowedMembers: true, serverId: true },
    });
    const member = await prisma.serverMember.findUnique({
      where: { userId_serverId: { userId: me, serverId: target.serverId } },
      include: { roles: { include: { role: true } } },
    });
    if (!channel || !member) return NextResponse.json({ error: "このチャンネルへのアクセス権がありません" }, { status: 403 });
    const roles = member.roles.map((r) => r.role);
    if (!canViewChannel(channel, { isOwner: target.server.ownerId === me, roles, serverMemberId: member.id })) {
      return NextResponse.json({ error: "このチャンネルへのアクセス権がありません" }, { status: 403 });
    }
  }

  const member = await prisma.serverMember.findUnique({
    where: { userId_serverId: { userId: me, serverId: target.serverId } },
    include: { roles: { include: { role: true } } },
  });
  const account = await prisma.user.findUnique({ where: { id: me }, select: { createdAt: true, isAdmin: true } });
  if (!member || !account) return NextResponse.json({ error: "このサーバーのメンバーではありません" }, { status: 403 });
  const isOwner = target.server.ownerId === me;
  if (!isOwner && !account.isAdmin) {
    const check = checkVerificationLevel(target.server.verificationLevel, account.createdAt, member.joinedAt);
    if (!check.ok) return NextResponse.json({ error: check.reason }, { status: 403 });
  }
  const roles = member.roles.map((r) => r.role);
  if (!isOwner && !hasServerPermission("MANAGE_MESSAGES", { isOwner: false, roles }) && findBlockedWord(source.content, target.server.blockedWords)) {
    return NextResponse.json({ error: "このサーバーでは使用できない言葉が含まれています" }, { status: 403 });
  }
  if (isRateLimited(`channel-msg:${me}`, 8, 10_000)) {
    return NextResponse.json({ error: "メッセージの送信間隔が短すぎます" }, { status: 429 });
  }

  const msg = await prisma.channelMessage.create({
    data: {
      content: source.content,
      imageUrl: source.imageUrl,
      images: source.images,
      channelId: targetChannelId,
      userId: me,
      forwardedFromId: source.id,
    },
    include: {
      user: { select: { id: true, username: true, displayName: true, avatarUrl: true, avatarDecoration: true, badges: true, isAdmin: true, createdAt: true, bannerUrl: true, customStatus: true, accentColor: true, bio: true } },
      forwardedFrom: {
        select: {
          id: true, content: true, channelId: true,
          user: { select: { id: true, username: true, displayName: true, avatarUrl: true } },
          channel: { select: { id: true, name: true } },
        },
      },
    },
  });

  const audience = await getChannelAudience(targetChannelId);
  const audienceIds = (audience?.memberUserIds ?? []).filter((id) => id !== me);
  pushUnreadChanged(audienceIds, { kind: "channel", channelId: targetChannelId, serverId: target.serverId });
  const { channel, ...msgOut } = msg as any;
  pushChannelMessage({ ...msgOut, reactions: [] }, targetChannelId);
  return NextResponse.json({ ...msgOut, reactions: [] });
}
