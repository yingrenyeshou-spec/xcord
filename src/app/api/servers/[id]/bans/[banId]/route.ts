import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { logAudit } from "@/lib/auditLog";
import { hasServerPermission } from "@/lib/permissions";

export async function DELETE(_: Request, context: { params: Promise<{ id: string; banId: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });

  const server = await prisma.server.findUnique({ where: { id: params.id } });
  if (!server) return NextResponse.json({ error: "見つかりません" }, { status: 404 });

  const isOwner = server.ownerId === session.user.id;
  if (!isOwner) {
    const me = await prisma.serverMember.findUnique({
      where: { userId_serverId: { userId: session.user.id, serverId: params.id } },
      include: { roles: { include: { role: true } } },
    });
    const roles = me?.roles.map((r) => r.role) || [];
    if (!hasServerPermission("BAN_MEMBERS", { isOwner: false, roles })) {
      return NextResponse.json({ error: "権限がありません" }, { status: 403 });
    }
  }

  const ban = await prisma.serverBan.findUnique({ where: { id: params.banId }, include: { user: { select: { username: true } } } });
  if (!ban || ban.serverId !== params.id) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  await prisma.serverBan.delete({ where: { id: params.banId } });
  await logAudit({ serverId: params.id, actorId: session.user.id, action: "member.unban", targetType: "user", targetId: ban?.userId || null, targetName: ban?.user ? `@${ban.user.username}` : null });
  return NextResponse.json({ ok: true });
}
