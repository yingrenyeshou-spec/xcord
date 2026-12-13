import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { logAudit } from "@/lib/auditLog";
import { SERVER_PERMISSIONS, hasServerPermission, effectivePermissions, topRolePosition } from "@/lib/permissions";
import { pushServerEvent, recheckServerVoiceAccess } from "@/lib/realtimeNotify";
import { broadcastAllStageSpeakers } from "@/lib/stage";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";
import { safeText } from "@/lib/validation";
import { isRateLimited } from "@/lib/rateLimit";

const ALLOWED_PERMS = new Set(SERVER_PERMISSIONS.map((p) => p.id));
// ロールアイコン: 通常のUnicode絵文字、または ":絵文字名:" 形式のサーバーカスタム絵文字
const ICON_RE = /^(:[a-zA-Z0-9_]+:|\S{1,8})$/u;

// オーナー、またはMANAGE_ROLES権限を持ち、かつ対象ロールより自分の最高ロールが上位のメンバーのみ許可
async function ensureCanManageRole(serverId: string, roleId: string, userId: string) {
  const server = await prisma.server.findUnique({ where: { id: serverId } });
  if (!server) return { ok: false as const, status: 404, error: "見つかりません" };

  const targetRole = await prisma.role.findUnique({ where: { id: roleId } });
  if (!targetRole || targetRole.serverId !== serverId) {
    return { ok: false as const, status: 404, error: "ロールが見つかりません" };
  }

  if (server.ownerId === userId) {
    return { ok: true as const, isOwner: true as const, myRoles: [] as any[], role: targetRole };
  }

  const member = await prisma.serverMember.findUnique({
    where: { userId_serverId: { userId, serverId } },
    include: { roles: { include: { role: true } } },
  });
  const myRoles = member?.roles.map((r) => r.role) || [];
  if (!hasServerPermission("MANAGE_ROLES", { isOwner: false, roles: myRoles })) {
    return { ok: false as const, status: 403, error: "ロールを編集できるのはオーナーまたはロール管理権限を持つメンバーのみです" };
  }
  if (targetRole.position >= topRolePosition(myRoles)) {
    return { ok: false as const, status: 403, error: "自分より上位、または同じ順位のロールは編集できません" };
  }
  return { ok: true as const, isOwner: false as const, myRoles, role: targetRole };
}

export async function PATCH(req: Request, context: { params: Promise<{ id: string; roleId: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const check = await ensureCanManageRole(params.id, params.roleId, session.user.id);
  if (!check.ok) return NextResponse.json({ error: check.error }, { status: check.status });

  let body: any;
  try {
    body = await parseJsonBody(req);
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  if (!body) return NextResponse.json({ error: "リクエストの形式が不正です" }, { status: 400 });
  const data: any = {};
  if (typeof body.name === "string") {
    const name = body.name.slice(0, 30).trim();
    if (!name) return NextResponse.json({ error: "ロール名は必須です" }, { status: 400 });
    if (!safeText(30).safeParse(name).success) {
      return NextResponse.json({ error: "ロール名に制御文字は使用できません" }, { status: 400 });
    }
    // @everyone ロールは名前を変えられない。
    if (check.role.isEveryone && name !== "@everyone") {
      return NextResponse.json({ error: "@everyone の名前は変えられません" }, { status: 400 });
    }
    data.name = name;
  }
  if (body.color === null || (typeof body.color === "string" && /^#[0-9a-fA-F]{6}$/.test(body.color))) {
    data.color = body.color;
  }
  if (body.secondaryColor === null || (typeof body.secondaryColor === "string" && /^#[0-9a-fA-F]{6}$/.test(body.secondaryColor))) {
    data.secondaryColor = body.secondaryColor;
  }
  if (typeof body.gradientEnabled === "boolean") {
    data.gradientEnabled = body.gradientEnabled;
  }
  if (typeof body.hoist === "boolean") {
    data.hoist = body.hoist;
  }
  if (typeof body.mentionable === "boolean") {
    data.mentionable = body.mentionable;
  }
  if (body.icon === null) {
    data.icon = null;
  } else if (typeof body.icon === "string") {
    const iconRaw = body.icon.trim();
    if (!iconRaw) {
      data.icon = null;
    } else if (ICON_RE.test(iconRaw)) {
      data.icon = iconRaw;
    }
  }
  if (Array.isArray(body.permissions)) {
    let permissions = body.permissions.filter((p: string) => ALLOWED_PERMS.has(p as any));
    // オーナー以外は、自分が持たない権限を付与できない(権限昇格の防止)
    if (!check.isOwner) {
      const myPerms = effectivePermissions({ isOwner: false, roles: check.myRoles });
      permissions = permissions.filter((p: string) => myPerms.has(p));
    }
    data.permissions = permissions;
  }

  // 空データ（{} や認識されない項目だけ）では Prisma の更新が検証エラーで 500 になるため 400 にする。
  // レート制限の前に置き、空データで制限を消費させない。
  if (Object.keys(data).length === 0) {
    return NextResponse.json({ error: "変更する項目がありません" }, { status: 400 });
  }

  // ロール編集の連打も作成と同じくユーザー単位1分に10回まで。
  if (isRateLimited(`role:edit:${session.user.id}`, 10, 60_000)) {
    return NextResponse.json({ error: "ロールの編集回数が多すぎます。少し待ってください" }, { status: 429 });
  }
  const role = await prisma.role.update({ where: { id: params.roleId }, data });
  pushServerEvent(params.id, "server:role-update", { action: "updated", role });
  // 2026-12-13 連続スイープ 0541 #1: 権限を外したロールで非公開
  // チャンネルの閲覧権を失った人をボイス部屋・購読から追い出す。
  recheckServerVoiceAccess(params.id);
  // 2026-12-13 1341 #6: MANAGE_CHANNELS の増減でステージ発言権が
  // 変わるため、全ステージへスピーカー状態を再配信する。
  void broadcastAllStageSpeakers(params.id);
  await logAudit({ serverId: params.id, actorId: session.user.id, action: "role.update", targetType: "role", targetId: role.id, targetName: role.name });
  return NextResponse.json(role);
}

export async function DELETE(_: Request, context: { params: Promise<{ id: string; roleId: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const check = await ensureCanManageRole(params.id, params.roleId, session.user.id);
  if (!check.ok) return NextResponse.json({ error: check.error }, { status: check.status });

  const deletedRole = await prisma.role.findUnique({ where: { id: params.roleId }, select: { name: true, isEveryone: true } });
  if (deletedRole?.isEveryone) {
    return NextResponse.json({ error: "@everyone は削除できません" }, { status: 400 });
  }
  // ロール削除の連打も作成と同じくユーザー単位1分に10回まで。
  if (isRateLimited(`role:delete:${session.user.id}`, 10, 60_000)) {
    return NextResponse.json({ error: "ロールの削除回数が多すぎます。少し待ってください" }, { status: 429 });
  }
  await prisma.role.delete({ where: { id: params.roleId } });
  await logAudit({ serverId: params.id, actorId: session.user.id, action: "role.delete", targetType: "role", targetId: params.roleId, targetName: deletedRole?.name || null });
  pushServerEvent(params.id, "server:role-update", { action: "deleted", roleId: params.roleId });
  // 0541 #1: ロール削除で閲覧権を失った人をボイス部屋・購読から追い出す。
  recheckServerVoiceAccess(params.id);
  // 2026-12-13 1341 #6: ロール削除でも全ステージへ再配信する。
  void broadcastAllStageSpeakers(params.id);
  return NextResponse.json({ ok: true });
}
