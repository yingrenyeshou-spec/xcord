import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { hasServerPermission } from "@/lib/permissions";

// Bot の削除（B-53）。トークンとサーバーメンバーシップを消す。
// Bot ユーザー行は残す（過去の投稿の表示が壊れないように）。
export async function DELETE(_: Request, context: { params: Promise<{ id: string; botId: string }> }) {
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
    if (!hasServerPermission("MANAGE_CHANNELS", { isOwner: false, roles })) {
      return NextResponse.json({ error: "権限がありません" }, { status: 403 });
    }
  }
  const bot = await prisma.botToken.findUnique({ where: { id: params.botId } });
  if (!bot || bot.serverId !== params.id) {
    return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  }
  await prisma.botToken.delete({ where: { id: params.botId } });
  await prisma.serverMember.deleteMany({ where: { serverId: params.id, userId: bot.botUserId } });
  return NextResponse.json({ ok: true });
}
