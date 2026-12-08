import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { hasServerPermission } from "@/lib/permissions";
import { pushServerEvent } from "@/lib/realtimeNotify";
import { logAudit } from "@/lib/auditLog";
import { isRateLimited } from "@/lib/rateLimit";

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
  // 2026-12-08 日次 #17: アーカイブ／復活の連打を抑える（作成と同じくレート制限）。
  if (isRateLimited(`thread-archive:${session.user.id}`, 10, 60_000)) {
    return NextResponse.json({ error: "アーカイブの切り替え間隔が短すぎます" }, { status: 429 });
  }
  const updated = await prisma.channel.update({
    where: { id: params.threadId },
    data: { archivedAt: archived ? new Date() : null },
  });
  // 2026-12-08 日次 #17: 他クライアントへ配信し、監査ログにも残す
  // （従来は DB 更新だけで、他クライアントの一覧は古いままだった）。
  pushServerEvent(params.id, "server:channel-update", {
    action: "updated",
    channel: { id: updated.id, archivedAt: updated.archivedAt, threadOfId: params.channelId },
  });
  await logAudit({
    serverId: params.id,
    actorId: session.user.id,
    action: archived ? "thread.archive" : "thread.unarchive",
    targetType: "channel",
    targetId: updated.id,
    targetName: thread.name,
  });
  return NextResponse.json({ id: updated.id, archivedAt: updated.archivedAt });
}
