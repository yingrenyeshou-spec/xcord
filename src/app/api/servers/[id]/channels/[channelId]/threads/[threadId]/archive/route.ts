import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { hasServerPermission } from "@/lib/permissions";

// スレッドのアーカイブ／復活（B-49）。スレッド作成者、オーナー、
// MANAGE_CHANNELS 権限のメンバーのみ。
export async function POST(req: Request, context: { params: Promise<{ id: string; channelId: string; threadId: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const server = await prisma.server.findUnique({ where: { id: params.id } });
  if (!server) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  const thread = await prisma.channel.findUnique({ where: { id: params.threadId } });
  if (!thread || thread.serverId !== params.id || thread.threadOfId !== params.channelId) {
    return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  }
  const isOwner = server.ownerId === session.user.id;
  const member = await prisma.serverMember.findUnique({
    where: { userId_serverId: { userId: session.user.id, serverId: params.id } },
    include: { roles: { include: { role: true } } },
  });
  if (!member) return NextResponse.json({ error: "このサーバーのメンバーではありません" }, { status: 403 });
  const myRoles = member.roles.map((r) => r.role);
  const canManage = isOwner || hasServerPermission("MANAGE_CHANNELS", { isOwner: false, roles: myRoles });
  if (thread.createdById !== session.user.id && !canManage) {
    return NextResponse.json({ error: "権限がありません" }, { status: 403 });
  }
  const body = await req.json().catch(() => ({}));
  const archived = body.archived === true;
  const updated = await prisma.channel.update({
    where: { id: params.threadId },
    data: { archivedAt: archived ? new Date() : null },
  });
  return NextResponse.json({ id: updated.id, archivedAt: updated.archivedAt });
}
