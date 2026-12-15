import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { hasServerPermission, topRolePosition } from "@/lib/permissions";
import { pushServerEvent, recheckServerVoiceAccess } from "@/lib/realtimeNotify";
import { broadcastAllStageSpeakers } from "@/lib/stage";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";
import { isRateLimited } from "@/lib/rateLimit";
import { logAudit } from "@/lib/auditLog";

// オーナー、またはMANAGE_ROLES権限を持ち、対象ロールより自分の最高ロールが上位のメンバーのみ許可。
// 2026-12-15 日次 #8: 対象メンバー側の階層も見る。従来は対象ロールだけを
// 見ていたため、下位モデレーターがオーナーや上位管理者から下位ロール
// (@everyone 含む) を剥がせた。@everyone の付与／剥奪自体も禁止する
// (全員に自動付与される基本ロールで、剥がすと再参加まで戻らない)。
async function ensureCanAssign(serverId: string, roleId: string, userId: string, targetMemberId: string) {
  const server = await prisma.server.findUnique({ where: { id: serverId } });
  if (!server) return { ok: false as const, status: 404, error: "見つかりません" };

  const targetRole = await prisma.role.findUnique({ where: { id: roleId } });
  if (!targetRole || targetRole.serverId !== serverId) {
    return { ok: false as const, status: 404, error: "ロールが見つかりません" };
  }
  if (targetRole.isEveryone) {
    return { ok: false as const, status: 400, error: "@everyone ロールは付与・剥奪できません" };
  }

  const targetMember = await prisma.serverMember.findUnique({
    where: { id: targetMemberId },
    include: {
      user: { select: { username: true } },
      roles: { include: { role: { select: { position: true } } } },
    },
  });
  if (!targetMember || targetMember.serverId !== serverId) {
    return { ok: false as const, status: 404, error: "メンバーが見つかりません" };
  }

  if (server.ownerId === userId) return { ok: true as const, targetRole, targetMember };

  const member = await prisma.serverMember.findUnique({
    where: { userId_serverId: { userId, serverId } },
    include: { roles: { include: { role: true } } },
  });
  const myRoles = member?.roles.map((r) => r.role) || [];
  if (!hasServerPermission("MANAGE_ROLES", { isOwner: false, roles: myRoles })) {
    return { ok: false as const, status: 403, error: "ロールを割り当てる権限がありません" };
  }
  const myTop = topRolePosition(myRoles);
  if (targetRole.position >= myTop) {
    return { ok: false as const, status: 403, error: "自分より上位、または同じ順位のロールは付与できません" };
  }
  // 対象メンバー側の階層: オーナー、または自分の最高ロール以上のメンバーは
  // 触れない (自分自身への下位ロール付与／剥奪は従来通り許可する)。
  if (targetMember.userId !== userId) {
    if (targetMember.userId === server.ownerId) {
      return { ok: false as const, status: 403, error: "サーバーオーナーのロールは変更できません" };
    }
    const targetTop = topRolePosition(targetMember.roles.map((r) => r.role));
    if (targetTop >= 0 && targetTop >= myTop) {
      return { ok: false as const, status: 403, error: "自分と同等以上のロールを持つメンバーのロールは変更できません" };
    }
  }
  return { ok: true as const, targetRole, targetMember };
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

  const check = await ensureCanAssign(params.id, roleId, session.user.id, params.memberId);
  if (!check.ok) return NextResponse.json({ error: check.error }, { status: check.status });

  // #31: ロール付与の連打を防ぐ (ユーザー単位 10回/分)。
  if (isRateLimited(`member:role-assign:${session.user.id}`, 10, 60_000)) {
    return NextResponse.json({ error: "ロールの付与回数が多すぎます。少し待ってください" }, { status: 429 });
  }

  const existingAssignment = await prisma.serverMemberRole.findUnique({
    where: { serverMemberId_roleId: { serverMemberId: params.memberId, roleId } },
    select: { id: true },
  });
  await prisma.serverMemberRole.upsert({
    where: { serverMemberId_roleId: { serverMemberId: params.memberId, roleId } },
    update: {},
    create: { serverMemberId: params.memberId, roleId },
  });
  // 2026-12-15 日次 #12: ロール付与を監査ログに残す (実際に付いたときだけ)。
  if (!existingAssignment) {
    await logAudit({
      serverId: params.id, actorId: session.user.id, action: "member.role_assign",
      targetType: "user", targetId: check.targetMember.userId,
      targetName: `@${check.targetMember.user.username}`,
      details: { roleId, roleName: check.targetRole.name },
    });
  }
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

  const check = await ensureCanAssign(params.id, roleId, session.user.id, params.memberId);
  if (!check.ok) return NextResponse.json({ error: check.error }, { status: check.status });

  const removed = await prisma.serverMemberRole.deleteMany({ where: { serverMemberId: params.memberId, roleId } });
  // 2026-12-15 日次 #12: ロール剥奪を監査ログに残す (実際に外れたときだけ)。
  if (removed.count > 0) {
    await logAudit({
      serverId: params.id, actorId: session.user.id, action: "member.role_unassign",
      targetType: "user", targetId: check.targetMember.userId,
      targetName: `@${check.targetMember.user.username}`,
      details: { roleId, roleName: check.targetRole.name },
    });
  }
  pushServerEvent(params.id, "server:member-update", { action: "role-unassigned", memberId: params.memberId, roleId });
  // 2026-12-13 連続スイープ 0541 #1: ロールを外して非公開チャンネルの
  // 閲覧権を失った人をボイス部屋・購読から追い出す。
  recheckServerVoiceAccess(params.id);
  // 2026-12-13 1341 #6: ロール外しでステージ発言権を失った人へ
  // スピーカー状態を再配信する (recheck の強制 OFF と併用)。
  void broadcastAllStageSpeakers(params.id);
  return NextResponse.json({ ok: true });
}
