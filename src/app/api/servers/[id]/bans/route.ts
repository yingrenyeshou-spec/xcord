import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { logAudit } from "@/lib/auditLog";
import { hasServerPermission, topRolePosition } from "@/lib/permissions";
import { pushServerEvent, pushUserEvent } from "@/lib/realtimeNotify";
import { parseJsonBody } from "@/lib/safeJson";

async function ensureCanBan(serverId: string, userId: string) {
  const server = await prisma.server.findUnique({ where: { id: serverId } });
  if (!server) return { ok: false as const, status: 404, error: "見つかりません" };
  if (server.ownerId === userId) return { ok: true as const, server };
  const me = await prisma.serverMember.findUnique({
    where: { userId_serverId: { userId, serverId } },
    include: { roles: { include: { role: true } } },
  });
  const roles = me?.roles.map((r) => r.role) || [];
  if (!hasServerPermission("BAN_MEMBERS", { isOwner: false, roles })) {
    return { ok: false as const, status: 403, error: "権限がありません" };
  }
  return { ok: true as const, server };
}

export async function GET(_: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const check = await ensureCanBan(params.id, session.user.id);
  if (!check.ok) return NextResponse.json({ error: check.error }, { status: check.status });

  const bans = await prisma.serverBan.findMany({
    where: { serverId: params.id },
    orderBy: { createdAt: "desc" },
    include: {
      user: { select: { id: true, username: true, displayName: true, avatarUrl: true } },
      issuedBy: { select: { id: true, username: true, displayName: true } },
    },
  });
  return NextResponse.json(bans);
}

// メンバーをBAN(サーバーから削除し、再参加・招待リンクの利用を拒否する)
export async function POST(req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const check = await ensureCanBan(params.id, session.user.id);
  if (!check.ok) return NextResponse.json({ error: check.error }, { status: check.status });

  const body: any = await parseJsonBody(req);
  if (!body) return NextResponse.json({ error: "リクエストの形式が不正です" }, { status: 400 });
  const memberId = String(body.memberId || "");
  if (!memberId) return NextResponse.json({ error: "memberIdが必要です" }, { status: 400 });

  const target = await prisma.serverMember.findUnique({ where: { id: memberId } });
  if (!target || target.serverId !== params.id) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  if (target.userId === check.server.ownerId) {
    return NextResponse.json({ error: "サーバーを作成した本人はBANできません" }, { status: 400 });
  }

  if (target.userId === session.user.id) {
    return NextResponse.json({ error: "自分自身はBANできません" }, { status: 400 });
  }
  // ロール階層: オーナー以外は、自分と同じか上位のロールを持つメンバーをBANできない
  if (check.server.ownerId !== session.user.id) {
    const [mine, theirs] = await Promise.all([
      prisma.serverMemberRole.findMany({
        where: { member: { userId: session.user.id, serverId: params.id } },
        include: { role: { select: { position: true } } },
      }),
      prisma.serverMemberRole.findMany({ where: { serverMemberId: target.id }, include: { role: { select: { position: true } } } }),
    ]);
    const targetTop = topRolePosition(theirs.map((r) => r.role));
    if (targetTop >= 0 && targetTop >= topRolePosition(mine.map((r) => r.role))) {
      return NextResponse.json({ error: "自分と同等以上のロールを持つメンバーはBANできません" }, { status: 403 });
    }
  }

  const reason = typeof body.reason === "string" ? body.reason.slice(0, 200) : null;

  await prisma.$transaction([
    prisma.serverMember.delete({ where: { id: memberId } }),
    prisma.serverBan.upsert({
      where: { serverId_userId: { serverId: params.id, userId: target.userId } },
      update: { reason, issuedById: session.user.id },
      create: { serverId: params.id, userId: target.userId, reason, issuedById: session.user.id },
    }),
  ]);

  // メンバー一覧と、BANされた本人のサーバーレール/画面に反映する
  pushServerEvent(params.id, "server:member-update", { action: "banned", memberId, userId: target.userId });
  pushUserEvent(target.userId, "server:list-changed", { action: "removed", serverId: params.id });

  const banTargetUser = await prisma.user.findUnique({ where: { id: target.userId }, select: { username: true } });
  await logAudit({ serverId: params.id, actorId: session.user.id, action: "member.ban", targetType: "user", targetId: target.userId, targetName: banTargetUser ? `@${banTargetUser.username}` : null, details: reason ? { reason } : null });

  return NextResponse.json({ ok: true });
}
