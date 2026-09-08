import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { hasServerPermission } from "@/lib/permissions";
import { pushServerEvent } from "@/lib/realtimeNotify";

export async function POST(req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const server = await prisma.server.findUnique({ where: { id: params.id } });
  if (!server) return NextResponse.json({ error: "見つかりません" }, { status: 404 });

  const isOwner = server.ownerId === session.user.id;
  if (!isOwner) {
    const member = await prisma.serverMember.findUnique({
      where: { userId_serverId: { userId: session.user.id, serverId: params.id } },
      include: { roles: { include: { role: true } } },
    });
    const roles = member?.roles.map((r) => r.role) || [];
    if (!hasServerPermission("MANAGE_CHANNELS", { isOwner: false, roles })) {
      return NextResponse.json({ error: "権限がありません" }, { status: 403 });
    }
  }

  const body = await req.json();
  const name = String(body.name || "").slice(0, 40).trim();
  const type = body.type === "voice" ? "voice" : "text";
  if (!name) return NextResponse.json({ error: "名前が必要" }, { status: 400 });
  const categoryId = typeof body.categoryId === "string" ? body.categoryId : null;
  const isPrivate = body.isPrivate === true;
  const allowedRoleIds: string[] = Array.isArray(body.allowedRoleIds) ? body.allowedRoleIds.filter((x: unknown) => typeof x === "string") : [];
  const allowedMemberIds: string[] = Array.isArray(body.allowedMemberIds) ? body.allowedMemberIds.filter((x: unknown) => typeof x === "string") : [];

  const channel = await prisma.channel.create({
    data: {
      name,
      serverId: params.id,
      type,
      categoryId,
      isPrivate,
      allowedRoles: isPrivate && allowedRoleIds.length ? { create: allowedRoleIds.map((roleId) => ({ roleId })) } : undefined,
      allowedMembers: isPrivate && allowedMemberIds.length ? { create: allowedMemberIds.map((serverMemberId) => ({ serverMemberId })) } : undefined,
    },
    include: { allowedRoles: true, allowedMembers: true },
  });
  pushServerEvent(params.id, "server:channel-update", { action: "created", channel });
  return NextResponse.json(channel);
}
