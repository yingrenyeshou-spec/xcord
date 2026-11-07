import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { sendWelcomeMessage } from "@/lib/welcomeMessage";
import { pushServerEvent, pushUserEvent } from "@/lib/realtimeNotify";

export async function GET(_: Request, context: { params: Promise<{ code: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) {
    return NextResponse.json({ error: "未認証" }, { status: 401 });
  }

  const server = await prisma.server.findUnique({
    where: { inviteCode: params.code },
    select: {
      id: true,
      name: true,
      description: true,
      iconUrl: true,
      owner: { select: { username: true, displayName: true } },
      _count: { select: { members: true, channels: true } },
      members: {
        where: { userId: session.user.id },
        select: { id: true },
      },
    },
  });

  if (!server) {
    return NextResponse.json({ error: "招待リンクが無効か、有効期限が切れています" }, { status: 404 });
  }

  const { members, ...preview } = server;
  return NextResponse.json({ ...preview, alreadyMember: members.length > 0 });
}

export async function POST(_: Request, context: { params: Promise<{ code: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) {
    return NextResponse.json({ error: "未認証" }, { status: 401 });
  }

  const server = await prisma.server.findUnique({
    where: { inviteCode: params.code },
    select: { id: true },
  });
  if (!server) {
    return NextResponse.json({ error: "招待リンクが無効か、有効期限が切れています" }, { status: 404 });
  }

  const banned = await prisma.serverBan.findUnique({
    where: { serverId_userId: { serverId: server.id, userId: session.user.id } },
  });
  if (banned) {
    return NextResponse.json({ error: "このサーバーへの参加が制限されています" }, { status: 403 });
  }

  const existing = await prisma.serverMember.findUnique({
    where: { userId_serverId: { userId: session.user.id, serverId: server.id } },
  });
  if (!existing) {
    const created = await prisma.serverMember.create({
      data: { userId: session.user.id, serverId: server.id, role: "member" },
    });
    await sendWelcomeMessage(server.id, session.user.id);
    // 既存メンバーの一覧と、参加者本人のサーバーレールにリアルタイム反映する
    pushServerEvent(server.id, "server:member-update", { action: "joined", memberId: created.id, userId: session.user.id });
    pushUserEvent(session.user.id, "server:list-changed", { action: "joined", serverId: server.id });
  }

  return NextResponse.json({ ok: true, serverId: server.id });
}
