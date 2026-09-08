import { pushServerEvent } from "@/lib/realtimeNotify";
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

export async function PATCH(req: Request, context: { params: Promise<{ id: string; channelId: string }> }) {
  const params = await context.params;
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
  if (typeof body.isPrivate === "boolean") data.isPrivate = body.isPrivate;

  const hasRoleList = Array.isArray(body.allowedRoleIds);
  const hasMemberList = Array.isArray(body.allowedMemberIds);
  const allowedRoleIds: string[] = hasRoleList ? body.allowedRoleIds.filter((x: unknown) => typeof x === "string") : [];
  const allowedMemberIds: string[] = hasMemberList ? body.allowedMemberIds.filter((x: unknown) => typeof x === "string") : [];

  const channel = await prisma.$transaction(async (tx) => {
    const updated = await tx.channel.update({ where: { id: params.channelId }, data });
    // 許可ロール・許可メンバーのリストが渡された場合は丸ごと入れ替える(差分計算はせずシンプルに)
    if (hasRoleList) {
      await tx.channelRoleAccess.deleteMany({ where: { channelId: params.channelId } });
      if (allowedRoleIds.length) {
        await tx.channelRoleAccess.createMany({
          data: allowedRoleIds.map((roleId) => ({ channelId: params.channelId, roleId })),
          skipDuplicates: true,
        });
      }
    }
    if (hasMemberList) {
      await tx.channelMemberAccess.deleteMany({ where: { channelId: params.channelId } });
      if (allowedMemberIds.length) {
        await tx.channelMemberAccess.createMany({
          data: allowedMemberIds.map((serverMemberId) => ({ channelId: params.channelId, serverMemberId })),
          skipDuplicates: true,
        });
      }
    }
    return tx.channel.findUnique({ where: { id: params.channelId }, include: { allowedRoles: true, allowedMembers: true } });
  });

  return NextResponse.json(channel);
}

export async function DELETE(_: Request, context: { params: Promise<{ id: string; channelId: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const check = await ensureCanManage(params.id, session.user.id);
  if (!check.ok) return NextResponse.json({ error: check.error }, { status: check.status });

  const remaining = await prisma.channel.count({ where: { serverId: params.id } });
  if (remaining <= 1) return NextResponse.json({ error: "最後の1つのチャンネルは削除できません" }, { status: 400 });

  await prisma.channel.delete({ where: { id: params.channelId } });
  return NextResponse.json({ ok: true });
}
