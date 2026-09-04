import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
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

  await prisma.serverBan.delete({ where: { id: params.banId } });
  return NextResponse.json({ ok: true });
}
