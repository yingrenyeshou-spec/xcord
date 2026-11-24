import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { logAudit } from "@/lib/auditLog";
import { hasServerPermission, topRolePosition } from "@/lib/permissions";
import { isRateLimited } from "@/lib/rateLimit";
import { pushServerEvent } from "@/lib/realtimeNotify";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";

async function ensureCanModerate(serverId: string, userId: string) {
  const server = await prisma.server.findUnique({ where: { id: serverId } });
  if (!server) return { ok: false as const, status: 404, error: "見つかりません" };
  if (server.ownerId === userId) return { ok: true as const, server };
  const me = await prisma.serverMember.findUnique({
    where: { userId_serverId: { userId, serverId } },
    include: { roles: { include: { role: true } } },
  });
  const roles = me?.roles.map((r) => r.role) || [];
  if (!hasServerPermission("TIMEOUT_MEMBERS", { isOwner: false, roles })) {
    return { ok: false as const, status: 403, error: "権限がありません" };
  }
  return { ok: true as const, server };
}

// メンバーをタイムアウト(指定した分数の間、送信等を制限)
export async function PATCH(req: Request, context: { params: Promise<{ id: string; memberId: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 日次 11-17 #31: モデレーション操作の連打を抑える (ユーザー単位 10回/分)。
  if (isRateLimited(`server-timeout:${session.user.id}`, 10, 60_000)) {
    return NextResponse.json({ error: "操作が多すぎます。少し待ってください" }, { status: 429 });
  }
  const check = await ensureCanModerate(params.id, session.user.id);
  if (!check.ok) return NextResponse.json({ error: check.error }, { status: check.status });

  const target = await prisma.serverMember.findUnique({ where: { id: params.memberId } });
  if (!target || target.serverId !== params.id) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  if (target.userId === check.server.ownerId) {
    return NextResponse.json({ error: "サーバーを作成した本人はタイムアウトできません" }, { status: 400 });
  }

  let body: any;
  try {
    body = await parseJsonBody(req);
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  if (!body) return NextResponse.json({ error: "リクエストの形式が不正です" }, { status: 400 });
  const minutes = Number(body.minutes);
  if (!Number.isFinite(minutes) || minutes <= 0 || minutes > 60 * 24 * 28) {
    return NextResponse.json({ error: "分数が不正です" }, { status: 400 });
  }

  if (target.userId === session.user.id) {
    return NextResponse.json({ error: "自分自身にはタイムアウトを設定できません" }, { status: 400 });
  }

  // F3: キック/BAN と同じロール階層チェック。オーナー以外は、自分と同等以上の
  // ロールを持つメンバーにタイムアウトを設定できない。従来は TIMEOUT_MEMBERS
  // 権限さえあれば下位モデレーターが上位をタイムアウトできた。
  if (check.server.ownerId !== session.user.id) {
    const me = await prisma.serverMember.findUnique({
      where: { userId_serverId: { userId: session.user.id, serverId: params.id } },
      include: { roles: { include: { role: true } } },
    });
    const myRoles = me?.roles.map((r) => r.role) || [];
    const targetRoles = await prisma.serverMemberRole.findMany({
      where: { serverMemberId: target.id },
      include: { role: { select: { position: true } } },
    });
    const targetTop = topRolePosition(targetRoles.map((r) => r.role));
    const myTop = topRolePosition(myRoles);
    if (targetTop >= 0 && targetTop >= myTop) {
      return NextResponse.json({ error: "自分と同等以上のロールを持つメンバーはタイムアウトできません" }, { status: 403 });
    }
  }

  const timeoutUntil = new Date(Date.now() + minutes * 60 * 1000);
  const timeoutTargetUser = await prisma.user.findUnique({ where: { id: target.userId }, select: { username: true } });
  const member = await prisma.serverMember.update({ where: { id: params.memberId }, data: { timeoutUntil } });
  await logAudit({ serverId: params.id, actorId: session.user.id, action: "member.timeout", targetType: "user", targetId: target.userId, targetName: timeoutTargetUser ? `@${timeoutTargetUser.username}` : null, details: { minutes } });
  pushServerEvent(params.id, "server:member-update", { action: "timeout", memberId: member.id, userId: member.userId });
  // 日次 2026-11-24 #2 (a): 通話中の対象者をその場で追い出す。
  // server.js が公開する global._evictTimedOutVoiceUser 経由 (同一プロセス)。
  // server.js が動いていない環境 (next dev 単体) では無く、?. で何もしない。
  // 追い出しの失敗はタイムアウト自体を失敗させない (握りつぶす)。
  try {
    await (global as any)._evictTimedOutVoiceUser?.(member.userId, params.id, timeoutUntil);
  } catch { /* noop */ }
  return NextResponse.json(member);
}

// タイムアウトを解除
export async function DELETE(_: Request, context: { params: Promise<{ id: string; memberId: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 日次 11-17 #31: モデレーション操作の連打を抑える (ユーザー単位 10回/分)。
  if (isRateLimited(`server-timeout:${session.user.id}`, 10, 60_000)) {
    return NextResponse.json({ error: "操作が多すぎます。少し待ってください" }, { status: 429 });
  }
  const check = await ensureCanModerate(params.id, session.user.id);
  if (!check.ok) return NextResponse.json({ error: check.error }, { status: check.status });

  // 別サーバーのメンバーIDを指定して、他サーバーのタイムアウトを解除できないようにする
  const target = await prisma.serverMember.findUnique({ where: { id: params.memberId } });
  if (!target || target.serverId !== params.id) return NextResponse.json({ error: "見つかりません" }, { status: 404 });

  // PATCH と同じガード。従来は TIMEOUT_MEMBERS 権限さえあれば自分の
  // タイムアウトを自分で解除でき、下位モデレーターが上位のタイムアウトも解除できた。
  if (target.userId === session.user.id) {
    return NextResponse.json({ error: "自分自身のタイムアウトは解除できません" }, { status: 400 });
  }
  if (check.server.ownerId !== session.user.id) {
    const me = await prisma.serverMember.findUnique({
      where: { userId_serverId: { userId: session.user.id, serverId: params.id } },
      include: { roles: { include: { role: true } } },
    });
    const myRoles = me?.roles.map((r) => r.role) || [];
    const targetRoles = await prisma.serverMemberRole.findMany({
      where: { serverMemberId: target.id },
      include: { role: { select: { position: true } } },
    });
    const targetTop = topRolePosition(targetRoles.map((r) => r.role));
    const myTop = topRolePosition(myRoles);
    if (targetTop >= 0 && targetTop >= myTop) {
      return NextResponse.json({ error: "自分と同等以上のロールを持つメンバーのタイムアウトは解除できません" }, { status: 403 });
    }
  }

  const untimeoutTargetUser = await prisma.user.findUnique({ where: { id: target.userId }, select: { username: true } });
  const member = await prisma.serverMember.update({ where: { id: params.memberId }, data: { timeoutUntil: null } });
  await logAudit({ serverId: params.id, actorId: session.user.id, action: "member.untimeout", targetType: "user", targetId: target.userId, targetName: untimeoutTargetUser ? `@${untimeoutTargetUser.username}` : null });
  pushServerEvent(params.id, "server:member-update", { action: "timeout-cleared", memberId: member.id, userId: member.userId });
  return NextResponse.json(member);
}
