import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { logAudit } from "@/lib/auditLog";
import { hasServerPermission } from "@/lib/permissions";
import { pushServerEvent } from "@/lib/realtimeNotify";
import { channelNameSchema } from "@/lib/validation";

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

  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") return NextResponse.json({ error: "入力内容が不正です" }, { status: 400 });
  const name = String(body.name || "").slice(0, 40).trim();
  if (name && !channelNameSchema.safeParse(name).success) return NextResponse.json({ error: "名前が不正です" }, { status: 400 });
  // B-51: フォーラムチャンネルも作れる（type: "forum"）。ステージも同様。
  const type = body.type === "voice" ? "voice" : body.type === "forum" ? "forum" : body.type === "stage" ? "stage" : "text";
  if (!name) return NextResponse.json({ error: "名前が必要" }, { status: 400 });
  const categoryId = typeof body.categoryId === "string" ? body.categoryId : null;
  const isPrivate = body.isPrivate === true;
  const allowedRoleIds: string[] = Array.isArray(body.allowedRoleIds) ? body.allowedRoleIds.filter((x: unknown) => typeof x === "string") : [];
  const allowedMemberIds: string[] = Array.isArray(body.allowedMemberIds) ? body.allowedMemberIds.filter((x: unknown) => typeof x === "string") : [];

  // #17: カテゴリ・ロール・メンバーが同一サーバー所属か確認する。
  if (categoryId) {
    const category = await prisma.category.findUnique({ where: { id: categoryId }, select: { serverId: true } });
    if (!category || category.serverId !== params.id) return NextResponse.json({ error: "カテゴリが見つかりません" }, { status: 400 });
  }
  if (allowedRoleIds.length > 0) {
    const uniqueRoleIds = [...new Set(allowedRoleIds)];
    const roles = await prisma.role.findMany({ where: { id: { in: uniqueRoleIds } }, select: { serverId: true } });
    if (roles.length !== uniqueRoleIds.length || roles.some((r) => r.serverId !== params.id)) {
      return NextResponse.json({ error: "このサーバーのロールではありません" }, { status: 400 });
    }
  }
  if (allowedMemberIds.length > 0) {
    const uniqueMemberIds = [...new Set(allowedMemberIds)];
    const members = await prisma.serverMember.findMany({ where: { id: { in: uniqueMemberIds }, serverId: params.id }, select: { id: true } });
    if (members.length !== uniqueMemberIds.length) {
      return NextResponse.json({ error: "このサーバーのメンバーではありません" }, { status: 400 });
    }
  }

  // 新規チャンネルはカテゴリの末尾へ。position を付けないと @default(0) になり
  // 先頭に割り込む（サーバーの並びでは同じ問題を修正済み）。
  // 同時作成で同じ position を採番しないよう、サーバー＋カテゴリ単位の
  // アドバイザリロックで採番から作成までを1トランザクションで直列化する。
  const channel = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`channel:${params.id}:${categoryId ?? "root"}`}))`;
    const maxChannelPos = await tx.channel.aggregate({
      where: { serverId: params.id, categoryId },
      _max: { position: true },
    });
    return tx.channel.create({
      data: {
        name,
        serverId: params.id,
        type,
        categoryId,
        isPrivate,
        position: (maxChannelPos._max.position ?? -1) + 1,
        allowedRoles: isPrivate && allowedRoleIds.length ? { create: allowedRoleIds.map((roleId) => ({ roleId })) } : undefined,
        allowedMembers: isPrivate && allowedMemberIds.length ? { create: allowedMemberIds.map((serverMemberId) => ({ serverMemberId })) } : undefined,
      },
      include: { allowedRoles: true, allowedMembers: true },
    });
  });
  pushServerEvent(params.id, "server:channel-update", { action: "created", channel });
  await logAudit({ serverId: params.id, actorId: session.user.id, action: "channel.create", targetType: "channel", targetId: channel.id, targetName: channel.name });
  return NextResponse.json(channel);
}
