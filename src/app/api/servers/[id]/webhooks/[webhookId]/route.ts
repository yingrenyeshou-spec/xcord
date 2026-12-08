import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { hasServerPermission } from "@/lib/permissions";
import { isRateLimited } from "@/lib/rateLimit";

export async function DELETE(_: Request, context: { params: Promise<{ id: string; webhookId: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const server = await prisma.server.findUnique({ where: { id: params.id } });
  if (!server) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  const isOwner = server.ownerId === session.user.id;
  const member = await prisma.serverMember.findUnique({
    where: { userId_serverId: { userId: session.user.id, serverId: params.id } },
    include: { roles: { include: { role: true } } },
  });
  const roles = member?.roles.map((r) => r.role) || [];
  if (!isOwner && !hasServerPermission("MANAGE_CHANNELS", { isOwner: false, roles })) {
    return NextResponse.json({ error: "権限がありません" }, { status: 403 });
  }
  const webhook = await prisma.webhook.findUnique({ where: { id: params.webhookId } });
  if (!webhook || webhook.serverId !== params.id) {
    return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  }
  // 2026-12-08 連続スイープ 0141 #11: 作成→削除→作成のループを防ぐため、
  // 削除もユーザー単位 10回/分で制限する (作成側と同じバケット流儀)。
  if (isRateLimited(`webhook:delete:${session.user.id}`, 10, 60_000)) {
    return NextResponse.json({ error: "Webhook の削除回数が多すぎます。少し待ってください" }, { status: 429 });
  }
  // 過去の投稿は残す（ChannelMessage.webhookId は SetNull）。
  await prisma.webhook.delete({ where: { id: params.webhookId } });
  return NextResponse.json({ ok: true });
}
