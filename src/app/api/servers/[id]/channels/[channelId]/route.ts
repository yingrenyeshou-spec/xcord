import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { hasServerPermission } from "@/lib/permissions";

async function ensureCanManage(serverId: string, userId: string) {
  const server = await prisma.server.findUnique({ where: { id: serverId } });
  if (!server) return { ok: false as const, status: 404, error: "見つかりません" };
  if (server.ownerId === userId) return { ok: true as const };
  const member = await prisma.serverMember.findUnique({
    where: { userId_serverId: { userId, serverId } },
    include: { roles: { include: { role: true } } },
  });
  const roles = member?.roles.map((r) => r.role) || [];
  if (!hasServerPermission("MANAGE_CHANNELS", { isOwner: false, roles })) {
    return { ok: false as const, status: 403, error: "権限がありません" };
  }
  return { ok: true as const };
}

export async function PATCH(req: Request, { params }: { params: { id: string; channelId: string } }) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const check = await ensureCanManage(params.id, session.user.id);
  if (!check.ok) return NextResponse.json({ error: check.error }, { status: check.status });

  const body = await req.json();
  const data: any = {};
  if (typeof body.name === "string") {
    const name = body.name.slice(0, 40).trim();
    if (!name) return NextResponse.json({ error: "チャンネル名は必須です" }, { status: 400 });
    data.name = name;
  }
  if (body.categoryId === null || typeof body.categoryId === "string") data.categoryId = body.categoryId || null;
  if (typeof body.position === "number") data.position = body.position;

  const channel = await prisma.channel.update({ where: { id: params.channelId }, data });
  return NextResponse.json(channel);
}

export async function DELETE(_: Request, { params }: { params: { id: string; channelId: string } }) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const check = await ensureCanManage(params.id, session.user.id);
  if (!check.ok) return NextResponse.json({ error: check.error }, { status: check.status });

  const remaining = await prisma.channel.count({ where: { serverId: params.id } });
  if (remaining <= 1) return NextResponse.json({ error: "最後の1つのチャンネルは削除できません" }, { status: 400 });

  await prisma.channel.delete({ where: { id: params.channelId } });
  return NextResponse.json({ ok: true });
}
