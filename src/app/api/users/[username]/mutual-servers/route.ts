import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

// GET /api/users/[username]/mutual-servers → 自分と相手の共通サーバー。
// 自分がメンバーであるサーバーのみ返す（相手の所属サーバー一覧を漏らさない）。
export async function GET(_req: Request, context: { params: Promise<{ username: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const me = session.user.id;

  const target = await prisma.user.findUnique({ where: { username: params.username }, select: { id: true } });
  if (!target) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  if (target.id === me) return NextResponse.json({ servers: [] });

  const myServers = await prisma.serverMember.findMany({ where: { userId: me }, select: { serverId: true } });
  const myServerIds = myServers.map((s) => s.serverId);
  if (myServerIds.length === 0) return NextResponse.json({ servers: [] });

  const mutual = await prisma.serverMember.findMany({
    where: { userId: target.id, serverId: { in: myServerIds } },
    select: { server: { select: { id: true, name: true, iconUrl: true } } },
    orderBy: { joinedAt: "asc" },
  });
  return NextResponse.json({ servers: mutual.map((m) => m.server) });
}
