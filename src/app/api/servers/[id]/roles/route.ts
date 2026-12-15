import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { logAudit } from "@/lib/auditLog";
import { SERVER_PERMISSIONS, hasServerPermission, effectivePermissions, topRolePosition } from "@/lib/permissions";
import { pushServerEvent } from "@/lib/realtimeNotify";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";
import { safeText } from "@/lib/validation";
import { isRateLimited } from "@/lib/rateLimit";

const MAX_ROLES_PER_SERVER = 250;

const ALLOWED_PERMS = new Set(SERVER_PERMISSIONS.map((p) => p.id));
// ロールアイコン: 通常のUnicode絵文字、または ":絵文字名:" 形式のサーバーカスタム絵文字。
// 想定外の長い文字列が紛れ込まないよう長さだけ緩くチェックする(絵文字はコードポイント的に長くなりうるため)。
const ICON_RE = /^(:[a-zA-Z0-9_]+:|\S{1,8})$/u;

async function ensureMember(serverId: string, userId: string) {
  const member = await prisma.serverMember.findUnique({ where: { userId_serverId: { userId, serverId } } });
  return !!member;
}

export async function GET(_: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  if (!(await ensureMember(params.id, session.user.id))) {
    return NextResponse.json({ error: "このサーバーのメンバーではありません" }, { status: 403 });
  }
  const roles = await prisma.role.findMany({ where: { serverId: params.id }, orderBy: { position: "desc" } });
  return NextResponse.json(roles);
}

// ロール作成(オーナー、またはMANAGE_ROLES権限を持つメンバー)
export async function POST(req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-12-15 連続スイープ 0141 #11: RL を認証直後へ前倒し (従来は認可DB・
  // ボディ解析の後で、連打が重処理を無制限に叩けた。失敗試行も数える)。
  // ロールは1サーバー250件まで (Discord と同じ上限)。作成の連打も1分に10回まで。
  if (isRateLimited(`role:create:${session.user.id}`, 10, 60_000)) {
    return NextResponse.json({ error: "ロールの作成回数が多すぎます。少し待ってください" }, { status: 429 });
  }

  const server = await prisma.server.findUnique({ where: { id: params.id } });
  if (!server) return NextResponse.json({ error: "見つかりません" }, { status: 404 });

  const isOwner = server.ownerId === session.user.id;
  const member = await prisma.serverMember.findUnique({
    where: { userId_serverId: { userId: session.user.id, serverId: params.id } },
    include: { roles: { include: { role: true } } },
  });
  const myRoles = member?.roles.map((r) => r.role) || [];
  if (!isOwner && !hasServerPermission("MANAGE_ROLES", { isOwner: false, roles: myRoles })) {
    return NextResponse.json({ error: "ロールを作成する権限がありません" }, { status: 403 });
  }

  let body: any;
  try {
    body = await parseJsonBody(req);
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  if (!body) return NextResponse.json({ error: "リクエストの形式が不正です" }, { status: 400 });
  const name = String(body.name || "").slice(0, 30).trim();
  if (!name) return NextResponse.json({ error: "ロール名は必須です" }, { status: 400 });
  if (!safeText(30).safeParse(name).success) {
    return NextResponse.json({ error: "ロール名に制御文字は使用できません" }, { status: 400 });
  }
  if (name.toLowerCase() === "@everyone") {
    return NextResponse.json({ error: "@everyone はシステム予約名です" }, { status: 400 });
  }
  const roleCount = await prisma.role.count({ where: { serverId: params.id } });
  if (roleCount >= MAX_ROLES_PER_SERVER) {
    return NextResponse.json({ error: `ロールは1サーバーにつき最大${MAX_ROLES_PER_SERVER}個までです` }, { status: 400 });
  }
  const color = typeof body.color === "string" && /^#[0-9a-fA-F]{6}$/.test(body.color) ? body.color : null;
  const secondaryColor = typeof body.secondaryColor === "string" && /^#[0-9a-fA-F]{6}$/.test(body.secondaryColor) ? body.secondaryColor : null;
  const gradientEnabled = !!color && !!secondaryColor && !!body.gradientEnabled;
  const iconRaw = typeof body.icon === "string" ? body.icon.trim() : "";
  const icon = iconRaw && ICON_RE.test(iconRaw) ? iconRaw : null;
  let permissions: string[] = Array.isArray(body.permissions)
    ? body.permissions.filter((p: string) => ALLOWED_PERMS.has(p as any))
    : [];

  // オーナー以外は、自分が持たない権限を新しいロールに付与できない(権限昇格の防止)
  if (!isOwner) {
    const myPerms = effectivePermissions({ isOwner: false, roles: myRoles });
    permissions = permissions.filter((p) => myPerms.has(p));
  }

  const maxPos = await prisma.role.aggregate({ where: { serverId: params.id }, _max: { position: true } });
  let position = (maxPos._max.position ?? 0) + 1;
  // オーナー以外は、自分の最高ロールより下位にしかロールを作成できない。
  // 編集・付与ガードは対象が自分より「下位」であることを要求するため、
  // 同順位で作ると本人が編集・付与できなくなる。最高位が @everyone (0)
  // しかない (またはロール無し) 場合は作成不可。
  if (!isOwner) {
    const myTop = topRolePosition(myRoles);
    if (myTop <= 0) {
      return NextResponse.json({ error: "自分の最高ロールより下位のロールを作成できません" }, { status: 403 });
    }
    position = Math.min(position, myTop - 1);
  }

  const role = await prisma.role.create({
    data: {
      serverId: params.id, name, color, secondaryColor, gradientEnabled, icon, permissions, position,
      hoist: body.hoist === true,
      mentionable: body.mentionable === true,
    },
  });
  pushServerEvent(params.id, "server:role-update", { action: "created", role });
  await logAudit({ serverId: params.id, actorId: session.user.id, action: "role.create", targetType: "role", targetId: role.id, targetName: role.name });
  return NextResponse.json(role);
}
