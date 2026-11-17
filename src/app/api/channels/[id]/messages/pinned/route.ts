import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { canViewChannel } from "@/lib/permissions";

export async function GET(_: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });

  const channel = await prisma.channel.findUnique({
    where: { id: params.id },
    select: { serverId: true, isPrivate: true, allowedRoles: true, allowedMembers: true, server: { select: { ownerId: true } } },
  });
  if (!channel) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  const member = await prisma.serverMember.findUnique({
    where: { userId_serverId: { userId: session.user.id, serverId: channel.serverId } },
    include: { roles: { include: { role: true } } },
  });
  if (!member) return NextResponse.json({ error: "アクセス権がありません" }, { status: 403 });
  // メンバーであるだけでは不十分。非公開チャンネルのピン留め内容が
  // 閲覧権限のないメンバーに漏れないよう、メッセージ GET と同じ閲覧チェックをする。
  const roles = member.roles.map((r) => r.role);
  if (!canViewChannel(channel, { isOwner: channel.server.ownerId === session.user.id, roles, serverMemberId: member.id })) {
    return NextResponse.json({ error: "アクセス権がありません" }, { status: 403 });
  }

  const messages = await prisma.channelMessage.findMany({
    where: { channelId: params.id, pinned: true },
    orderBy: { createdAt: "desc" },
    include: {
      user: { select: { id: true, username: true, displayName: true, avatarUrl: true } },
      replyTo: {
        select: {
          id: true,
          content: true,
          images: true,
          user: { select: { id: true, username: true, displayName: true, avatarUrl: true } },
        },
      },
    },
  });
  return NextResponse.json(messages);
}
