import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { hasServerPermission } from "@/lib/permissions";

export async function DELETE(_: Request, context: { params: Promise<{ id: string; emojiId: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });

  const server = await prisma.server.findUnique({ where: { id: params.id } });
  if (!server) return NextResponse.json({ error: "見つかりません" }, { status: 404 });

  if (server.ownerId !== session.user.id) {
    const member = await prisma.serverMember.findUnique({
      where: { userId_serverId: { userId: session.user.id, serverId: params.id } },
      include: { roles: { include: { role: true } } },
    });
    const roles = member?.roles.map((r) => r.role) || [];
    if (!hasServerPermission("MANAGE_EMOJIS", { isOwner: false, roles })) {
      return NextResponse.json({ error: "絵文字を管理する権限がありません" }, { status: 403 });
    }
  }

  const emoji = await prisma.serverEmoji.findUnique({ where: { id: params.emojiId }, select: { serverId: true } });
  if (!emoji || emoji.serverId !== params.id) return NextResponse.json({ error: "見つかりません" }, { status: 404 });

  await prisma.serverEmoji.delete({ where: { id: params.emojiId } });
  return NextResponse.json({ ok: true });
}
