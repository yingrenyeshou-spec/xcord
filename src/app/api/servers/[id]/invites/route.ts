// F6: 期限付き・回数制限付きの招待コード (複数発行)。
// 従来の Server.inviteCode (サーバーごとに 1 つの恒久コード) はそのまま残し、
// こちらは追加発行分。GET はオーナー／MANAGE_SERVER、作成・削除はオーナーのみ。
import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { logAudit } from "@/lib/auditLog";
import { generateAvailableServerInviteCode } from "@/lib/server-invites";
import { checkRateLimited } from "@/lib/rateLimitRedis";
import { isRateLimited } from "@/lib/rateLimit";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";
import { hasServerPermission } from "@/lib/permissions";

const inviteSelect = {
  id: true,
  code: true,
  expiresAt: true,
  maxUses: true,
  uses: true,
  createdAt: true,
  createdBy: { select: { id: true, username: true, displayName: true } },
} as const;

async function getMembership(serverId: string, userId: string) {
  const server = await prisma.server.findUnique({
    where: { id: serverId },
    select: {
      id: true,
      ownerId: true,
      members: {
        where: { userId },
        select: { id: true, roles: { select: { role: { select: { permissions: true } } } } },
      },
    },
  });
  if (!server || server.members.length === 0) return null;
  const isOwner = server.ownerId === userId;
  const roles = server.members[0].roles.map((r) => r.role);
  return {
    ...server,
    isOwner,
    // 2026-12-15 日次 #3: 招待一覧の閲覧は管理権限者に寄せる。
    canManage: isOwner || hasServerPermission("MANAGE_SERVER", { isOwner: false, roles }),
  };
}

export async function GET(_: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const membership = await getMembership(params.id, session.user.id);
  if (!membership) return NextResponse.json({ error: "このサーバーのメンバーではありません" }, { status: 403 });
  // 2026-12-15 日次 #3: 作成はオーナー限定なのに閲覧は全メンバー可で、
  // 有効な招待コード一覧が一般メンバーに漏れていた。
  if (!membership.canManage) return NextResponse.json({ error: "権限がありません" }, { status: 403 });

  // 2026-12-07 blitz 1741 #4: 件数上限も回数制限も無く、期限切れ招待も
  // 返し続けていた。take: 100・30回/分・期限切れ除外を付ける
  // (expiresAt が null の無期限招待は残す)。
  if (isRateLimited(`server-invites:${session.user.id}`, 30, 60_000)) {
    return NextResponse.json({ error: "取得回数が多すぎます。少し待ってください" }, { status: 429 });
  }
  const invites = await prisma.serverInvite.findMany({
    where: { serverId: params.id, OR: [{ expiresAt: null }, { expiresAt: { gte: new Date() } }] },
    orderBy: { createdAt: "desc" },
    take: 100,
    select: inviteSelect,
  });
  return NextResponse.json(invites);
}

export async function POST(req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const membership = await getMembership(params.id, session.user.id);
  if (!membership) return NextResponse.json({ error: "このサーバーのメンバーではありません" }, { status: 403 });
  if (!membership.isOwner) return NextResponse.json({ error: "権限がありません" }, { status: 403 });

  // C6: 招待の作成にも制限を付ける (オーナー単位 10 件/時)。
  if (await checkRateLimited(`invite:create:user:${session.user.id}`, 10, 60 * 60_000)) {
    return NextResponse.json({ error: "招待の作成回数が多すぎます。しばらくしてからお試しください" }, { status: 429 });
  }

  // #12: 不正 JSON は握りつぶさず 400 を返す。
  let body: any;
  try {
    body = await parseJsonBody(req);
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  if (!body) return NextResponse.json({ error: "リクエストの形式が不正です" }, { status: 400 });
  // expiresInHours: 1〜720 (30 日)。未指定・0 なら無期限。
  const expiresInHours = Number(body.expiresInHours);
  const expiresAt =
    Number.isFinite(expiresInHours) && expiresInHours > 0
      ? new Date(Date.now() + Math.min(720, expiresInHours) * 60 * 60_000)
      : null;
  // maxUses: 1〜1000。未指定・0 なら無制限。
  const maxUsesRaw = Number(body.maxUses);
  const maxUses =
    Number.isFinite(maxUsesRaw) && maxUsesRaw > 0 ? Math.min(1000, Math.floor(maxUsesRaw)) : null;

  const code = await generateAvailableServerInviteCode();
  const invite = await prisma.serverInvite.create({
    data: { serverId: params.id, code, createdById: session.user.id, expiresAt, maxUses },
    select: inviteSelect,
  });
  await logAudit({ serverId: params.id, actorId: session.user.id, action: "invite.create", targetType: "invite", targetId: invite.id, targetName: code });
  return NextResponse.json(invite);
}
