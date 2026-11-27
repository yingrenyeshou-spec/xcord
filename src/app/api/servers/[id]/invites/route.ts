// F6: 期限付き・回数制限付きの招待コード (複数発行)。
// 従来の Server.inviteCode (サーバーごとに 1 つの恒久コード) はそのまま残し、
// こちらは追加発行分。GET はメンバー、作成・削除はオーナーのみ。
import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { logAudit } from "@/lib/auditLog";
import { generateAvailableServerInviteCode } from "@/lib/server-invites";
import { checkRateLimited } from "@/lib/rateLimitRedis";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";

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
      members: { where: { userId }, select: { id: true } },
    },
  });
  if (!server || server.members.length === 0) return null;
  return { ...server, isOwner: server.ownerId === userId };
}

export async function GET(_: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const membership = await getMembership(params.id, session.user.id);
  if (!membership) return NextResponse.json({ error: "このサーバーのメンバーではありません" }, { status: 403 });

  const invites = await prisma.serverInvite.findMany({
    where: { serverId: params.id },
    orderBy: { createdAt: "desc" },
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
