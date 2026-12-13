import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { hasServerPermission, topRolePosition } from "@/lib/permissions";
import { pushServerEvent, recheckServerVoiceAccess } from "@/lib/realtimeNotify";
import { broadcastAllStageSpeakers } from "@/lib/stage";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";
import { isRateLimited } from "@/lib/rateLimit";

// オーナー、またはMANAGE_ROLES権限を持ち、対象ロールより自分の最高ロールが上位のメンバーのみ許可
async function ensureCanAssign(serverId: string, roleId: string, userId: string) {
  const server = await prisma.server.findUnique({ where: { id: serverId } });
  if (!server) return { ok: false as const, status: 404, error: "見つかりません" };

  const targetRole = await prisma.role.findUnique({ where: { id: roleId } });
  if (!targetRole || targetRole.serverId !== serverId) {
    return { ok: false as const, status: 404, error: "ロールが見つかりません" };
  }

  if (server.ownerId === userId) return { ok: true as const };

  const member = await prisma.serverMember.findUnique({
    where: { userId_serverId: { userId, serverId } },
    include: { roles: { include: { role: true } } },
  });
  const myRoles = member?.roles.map((r) => r.role) || [];
  if (!hasServerPermission("MANAGE_ROLES", { isOwner: false, roles: myRoles })) {
    return { ok: false as const, status: 403, error: "ロールを割り当てる権限がありません" };
  }
  if (targetRole.position >= topRolePosition(myRoles)) {
    return { ok: false as const, status: 403, error: "自分より上位、または同じ順位のロールは付与できません" };
  }
  return { ok: true as const };
}

// メンバーにロールを付与
export async function POST(req: Request, context: { params: Promise<{ id: string; memberId: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });

  let body: any;
  try {
    body = await parseJsonBody(req);
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  if (!body) return NextResponse.json({ error: "リクエストの形式が不正です" }, { status: 400 });
  const roleId = String(body.roleId || "");
  if (!roleId) return NextResponse.json({ error: "roleIdが必要です" }, { status: 400 });

  const check = await ensureCanAssign(params.id, roleId, session.user.id);
  if (!check.ok) return NextResponse.json({ error: check.error }, { status: check.status });

  const member = await prisma.serverMember.findUnique({ where: { id: params.memberId } });
  if (!member || member.serverId !== params.id) return NextResponse.json({ error: "メンバーが見つかりません" }, { status: 404 });

  // #31: ロール付与の連打を防ぐ (ユーザー単位 10回/分)。
  if (isRateLimited(`member:role-assign:${session.user.id}`, 10, 60_000)) {
    return NextResponse.json({ error: "ロールの付与回数が多すぎます。少し待ってください" }, { status: 429 });
  }

  await prisma.serverMemberRole.upsert({
    where: { serverMemberId_roleId: { serverMemberId: params.memberId, roleId } },
    update: {},
    create: { serverMemberId: params.memberId, roleId },
  });
  pushServerEvent(params.id, "server:member-update", { action: "role-assigned", memberId: params.memberId, roleId });
  // 2026-12-13 1341 #6: MANAGE_CHANNELS 持ちロールを付けたらステージ
  // スピーカーに加わるため、全ステージへ再配信する (外し側と対称)。
  void broadcastAllStageSpeakers(params.id);
  return NextResponse.json({ ok: true });
}

// メンバーからロールを外す
export async function DELETE(req: Request, context: { params: Promise<{ id: string; memberId: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-12-11 連続スイープ 0941 #6: POST と同じ 10回/分のバケット (付与・外しの往復をまとめて制限)。
  if (isRateLimited(`member:role-assign:${session.user.id}`, 10, 60_000)) {
    return NextResponse.json({ error: "操作が多すぎます。少し待ってください" }, { status: 429 });
  }

  const { searchParams } = new URL(req.url);
  const roleId = searchParams.get("roleId") || "";
  if (!roleId) return NextResponse.json({ error: "roleIdが必要です" }, { status: 400 });

  const check = await ensureCanAssign(params.id, roleId, session.user.id);
  if (!check.ok) return NextResponse.json({ error: check.error }, { status: check.status });

  // POST と同じく、存在しないメンバーへのロール外しは 404 を返す。
  const member = await prisma.serverMember.findUnique({ where: { id: params.memberId } });
  if (!member || member.serverId !== params.id) return NextResponse.json({ error: "メンバーが見つかりません" }, { status: 404 });

  await prisma.serverMemberRole.deleteMany({ where: { serverMemberId: params.memberId, roleId } });
  pushServerEvent(params.id, "server:member-update", { action: "role-unassigned", memberId: params.memberId, roleId });
  // 2026-12-13 連続スイープ 0541 #1: ロールを外して非公開チャンネルの
  // 閲覧権を失った人をボイス部屋・購読から追い出す。
  recheckServerVoiceAccess(params.id);
  // 2026-12-13 1341 #6: ロール外しでステージ発言権を失った人へ
  // スピーカー状態を再配信する (recheck の強制 OFF と併用)。
  void broadcastAllStageSpeakers(params.id);
  return NextResponse.json({ ok: true });
}
