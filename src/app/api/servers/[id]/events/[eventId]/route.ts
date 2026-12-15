import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { hasServerPermission } from "@/lib/permissions";
import { isRateLimited } from "@/lib/rateLimit";
import { logAudit } from "@/lib/auditLog";

// DELETE /api/servers/[id]/events/[eventId] → イベントを削除する（作成者 or チャンネル管理権限者）
export async function DELETE(_req: Request, context: { params: Promise<{ id: string; eventId: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-12-11 連続スイープ 0141 #3: イベントの削除は 10回/分まで (イベント作成と同じ)
  if (isRateLimited(`server-event-delete:${session.user.id}`, 10, 60_000)) {
    return NextResponse.json({ error: "操作が多すぎます。少し待ってください" }, { status: 429 });
  }

  const event = await prisma.scheduledEvent.findUnique({ where: { id: params.eventId } });
  if (!event || event.serverId !== params.id) return NextResponse.json({ error: "イベントが見つかりません" }, { status: 404 });

  const server = await prisma.server.findUnique({ where: { id: params.id } });
  const isOwner = server?.ownerId === session.user.id;
  let canManage = isOwner || event.createdById === session.user.id;
  if (!canManage) {
    const member = await prisma.serverMember.findUnique({
      where: { userId_serverId: { userId: session.user.id, serverId: params.id } },
      include: { roles: { include: { role: true } } },
    });
    canManage = hasServerPermission("MANAGE_CHANNELS", { isOwner: false, roles: member?.roles.map((r) => r.role) || [] });
  }
  if (!canManage) return NextResponse.json({ error: "権限がありません" }, { status: 403 });

  await prisma.scheduledEvent.delete({ where: { id: params.eventId } });
  await logAudit({ serverId: params.id, actorId: session.user.id, action: "event.delete", targetType: "event", targetId: params.eventId, targetName: event.name });
  return NextResponse.json({ ok: true });
}
