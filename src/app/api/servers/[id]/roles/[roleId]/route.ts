import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { SERVER_PERMISSIONS } from "@/lib/permissions";

const ALLOWED_PERMS = new Set(SERVER_PERMISSIONS.map((p) => p.id));

async function ensureOwner(serverId: string, userId: string) {
  const server = await prisma.server.findUnique({ where: { id: serverId } });
  if (!server) return { ok: false as const, status: 404, error: "見つかりません" };
  if (server.ownerId !== userId) {
    return { ok: false as const, status: 403, error: "ロールを編集できるのはサーバーを作成した本人のみです" };
  }
  return { ok: true as const };
}

export async function PATCH(req: Request, { params }: { params: { id: string; roleId: string } }) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const check = await ensureOwner(params.id, session.user.id);
  if (!check.ok) return NextResponse.json({ error: check.error }, { status: check.status });

  const body = await req.json();
  const data: any = {};
  if (typeof body.name === "string") {
    const name = body.name.slice(0, 30).trim();
    if (!name) return NextResponse.json({ error: "ロール名は必須です" }, { status: 400 });
    data.name = name;
  }
  if (body.color === null || (typeof body.color === "string" && /^#[0-9a-fA-F]{6}$/.test(body.color))) {
    data.color = body.color;
  }
  if (Array.isArray(body.permissions)) {
    data.permissions = body.permissions.filter((p: string) => ALLOWED_PERMS.has(p as any));
  }

  const role = await prisma.role.update({ where: { id: params.roleId }, data });
  return NextResponse.json(role);
}

export async function DELETE(_: Request, { params }: { params: { id: string; roleId: string } }) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const check = await ensureOwner(params.id, session.user.id);
  if (!check.ok) return NextResponse.json({ error: check.error }, { status: check.status });

  await prisma.role.delete({ where: { id: params.roleId } });
  return NextResponse.json({ ok: true });
}
