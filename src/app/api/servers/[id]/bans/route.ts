import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { hasServerPermission } from "@/lib/permissions";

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

  const body = await req.json();
  const memberId = String(body.memberId || "");
  if (!memberId) return NextResponse.json({ error: "memberIdが必要です" }, { status: 400 });

  const target = await prisma.serverMember.findUnique({ where: { id: memberId } });
  if (!target || target.serverId !== params.id) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  if (target.userId === check.server.ownerId) {
    return NextResponse.json({ error: "サーバーを作成した本人はBANできません" }, { status: 400 });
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

  return NextResponse.json({ ok: true });
}
