import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { hasServerPermission } from "@/lib/permissions";

async function getContext(msgId: string) {
  const msg = await prisma.channelMessage.findUnique({
    where: { id: msgId },
    include: { channel: { select: { serverId: true } } },
  });
  if (!msg) return null;
  return msg;
}

async function canManageMessages(serverId: string, userId: string) {
  const server = await prisma.server.findUnique({ where: { id: serverId } });
  if (!server) return false;
  if (server.ownerId === userId) return true;
  const member = await prisma.serverMember.findUnique({
    where: { userId_serverId: { userId, serverId } },
    include: { roles: { include: { role: true } } },
  });
  const roles = member?.roles.map((r) => r.role) || [];
  return hasServerPermission("MANAGE_MESSAGES", { isOwner: false, roles });
}

// 内容の編集(投稿者のみ) or ピン留めの切り替え(投稿者・権限保持者・オーナー)
export async function PATCH(req: Request, context: { params: Promise<{ id: string; msgId: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });

  const msg = await getContext(params.msgId);
  if (!msg) return NextResponse.json({ error: "見つかりません" }, { status: 404 });

  const body = await req.json();

  if (typeof body.pinned === "boolean") {
    const allowed = msg.userId === session.user.id || (await canManageMessages(msg.channel.serverId, session.user.id));
    if (!allowed) return NextResponse.json({ error: "権限がありません" }, { status: 403 });
    const updated = await prisma.channelMessage.update({ where: { id: params.msgId }, data: { pinned: body.pinned } });
    return NextResponse.json(updated);
  }

  if (msg.userId !== session.user.id) return NextResponse.json({ error: "権限がありません" }, { status: 403 });
  const content = String(body.content || "").slice(0, 2000);
  if (!content.trim()) return NextResponse.json({ error: "内容が空です" }, { status: 400 });

  const updated = await prisma.channelMessage.update({
    where: { id: params.msgId },
    data: { content, editedAt: new Date() },
  });
  return NextResponse.json(updated);
}

// 削除(投稿者・MANAGE_MESSAGES権限保持者・オーナー)
export async function DELETE(_: Request, context: { params: Promise<{ id: string; msgId: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });

  const msg = await getContext(params.msgId);
  if (!msg) return NextResponse.json({ error: "見つかりません" }, { status: 404 });

  const allowed = msg.userId === session.user.id || (await canManageMessages(msg.channel.serverId, session.user.id));
  if (!allowed) return NextResponse.json({ error: "権限がありません" }, { status: 403 });

  await prisma.channelMessage.delete({ where: { id: params.msgId } });
  return NextResponse.json({ ok: true });
}
