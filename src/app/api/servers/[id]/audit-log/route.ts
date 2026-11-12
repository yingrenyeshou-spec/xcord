import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { hasServerPermission } from "@/lib/permissions";

// GET /api/servers/[id]/audit-log?before=<ISO> → 監査ログ（新しい順、50件ずつ）。
// サーバー管理者（MANAGE_SERVER）またはオーナーのみ閲覧できる。
export async function GET(req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const me = session.user.id;

  const server = await prisma.server.findUnique({ where: { id: params.id }, select: { id: true, ownerId: true } });
  if (!server) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  const isOwner = server.ownerId === me;
  let canView = isOwner;
  if (!canView) {
    const member = await prisma.serverMember.findUnique({
      where: { userId_serverId: { userId: me, serverId: params.id } },
      include: { roles: { include: { role: true } } },
    });
    canView = hasServerPermission("MANAGE_SERVER", { isOwner: false, roles: member?.roles.map((r) => r.role) || [] });
  }
  if (!canView) return NextResponse.json({ error: "権限がありません" }, { status: 403 });

  const { searchParams } = new URL(req.url);
  const beforeParam = searchParams.get("before");
  const beforeDate = beforeParam && !Number.isNaN(Date.parse(beforeParam)) ? new Date(beforeParam) : null;

  const entries = await prisma.auditLog.findMany({
    where: { serverId: params.id, ...(beforeDate ? { createdAt: { lt: beforeDate } } : {}) },
    orderBy: { createdAt: "desc" },
    take: 51,
    include: { actor: { select: { id: true, username: true, displayName: true, avatarUrl: true } } },
  });
  const hasMore = entries.length > 50;
  return NextResponse.json({ entries: entries.slice(0, 50), hasMore });
}
