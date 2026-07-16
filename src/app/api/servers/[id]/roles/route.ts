import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { SERVER_PERMISSIONS } from "@/lib/permissions";

const ALLOWED_PERMS = new Set(SERVER_PERMISSIONS.map((p) => p.id));

async function ensureMember(serverId: string, userId: string) {
  const member = await prisma.serverMember.findUnique({ where: { userId_serverId: { userId, serverId } } });
  return !!member;
}

export async function GET(_: Request, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  if (!(await ensureMember(params.id, session.user.id))) {
    return NextResponse.json({ error: "このサーバーのメンバーではありません" }, { status: 403 });
  }
  const roles = await prisma.role.findMany({ where: { serverId: params.id }, orderBy: { position: "desc" } });
  return NextResponse.json(roles);
}

// ロール作成(サーバーを作成した本人のみ)
export async function POST(req: Request, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });

  const server = await prisma.server.findUnique({ where: { id: params.id } });
  if (!server) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  if (server.ownerId !== session.user.id) {
    return NextResponse.json({ error: "ロールを作成できるのはサーバーを作成した本人のみです" }, { status: 403 });
  }

  const body = await req.json();
  const name = String(body.name || "").slice(0, 30).trim();
  if (!name) return NextResponse.json({ error: "ロール名は必須です" }, { status: 400 });
  const color = typeof body.color === "string" && /^#[0-9a-fA-F]{6}$/.test(body.color) ? body.color : null;
  const permissions: string[] = Array.isArray(body.permissions)
    ? body.permissions.filter((p: string) => ALLOWED_PERMS.has(p as any))
    : [];

  const maxPos = await prisma.role.aggregate({ where: { serverId: params.id }, _max: { position: true } });
  const role = await prisma.role.create({
    data: {
      serverId: params.id,
      name,
      color,
      permissions,
      position: (maxPos._max.position ?? 0) + 1,
    },
  });
  return NextResponse.json(role);
}
