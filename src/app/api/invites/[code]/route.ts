// F6: 招待コードでの参加。まず期限付き・回数制限付きの ServerInvite を
// 探し、なければ従来の Server.inviteCode (恒久コード) にフォールバックする。
// 恒久コードは残す (移行パス: 既存リンクはそのまま使える。新規発行は
// ServerInvite を使い、恒久コードの再生成は従来通り /api/servers/[id]/invite)。
// 参加成功時に ServerInvite.uses を加算する (上限到達時は updateMany の
// 件数で判定し、同時参加の競合でも上限を超えない)。
import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { sendWelcomeMessage } from "@/lib/welcomeMessage";
import { pushServerEvent, pushUserEvent } from "@/lib/realtimeNotify";
import { checkRateLimited } from "@/lib/rateLimitRedis";
import { nextServerPosition } from "@/lib/serverPosition";

type ResolvedInvite = {
  serverId: string;
  inviteId: string | null;
  expiresAt: Date | null;
  maxUses: number | null;
  uses: number;
};

function isInviteUsable(invite: { expiresAt: Date | null; maxUses: number | null; uses: number }): boolean {
  if (invite.expiresAt && new Date(invite.expiresAt) <= new Date()) return false;
  if (invite.maxUses !== null && invite.uses >= invite.maxUses) return false;
  return true;
}

async function resolveInvite(code: string): Promise<ResolvedInvite | null> {
  const extra = await prisma.serverInvite.findUnique({
    where: { code },
    select: { id: true, serverId: true, expiresAt: true, maxUses: true, uses: true },
  });
  if (extra) {
    if (!isInviteUsable(extra)) return null;
    return { serverId: extra.serverId, inviteId: extra.id, expiresAt: extra.expiresAt, maxUses: extra.maxUses, uses: extra.uses };
  }
  const legacy = await prisma.server.findUnique({
    where: { inviteCode: code },
    select: { id: true },
  });
  if (!legacy) return null;
  return { serverId: legacy.id, inviteId: null, expiresAt: null, maxUses: null, uses: 0 };
}

export async function GET(_: Request, context: { params: Promise<{ code: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) {
    return NextResponse.json({ error: "未認証" }, { status: 401 });
  }

  const resolved = await resolveInvite(params.code);
  // 2026-12-08 日次 #8: 期限切れ・回数切れでも、既存メンバーならプレビュー＋
  // 「サーバーを開く」を返す（resolve 失敗を先に 404 にすると、参加済みの人
  // が古い招待リンクから自分のサーバーへ行けない）。メンバーでなければ従来通り 404。
  let inviteExpired = false;
  let effectiveResolved = resolved;
  if (!effectiveResolved) {
    const loose = await prisma.serverInvite.findUnique({
      where: { code: params.code },
      select: { serverId: true },
    });
    if (loose) {
      const membership = await prisma.serverMember.findUnique({
        where: { userId_serverId: { userId: session.user.id, serverId: loose.serverId } },
        select: { id: true },
      });
      if (membership) {
        effectiveResolved = { serverId: loose.serverId, inviteId: null, expiresAt: null, maxUses: null, uses: 0 };
        inviteExpired = true;
      }
    }
  }
  if (!effectiveResolved) {
    return NextResponse.json({ error: "招待リンクが無効か、有効期限が切れています" }, { status: 404 });
  }

  const server = await prisma.server.findUnique({
    where: { id: effectiveResolved.serverId },
    select: {
      id: true,
      name: true,
      description: true,
      iconUrl: true,
      owner: { select: { username: true, displayName: true } },
      _count: { select: { members: true, channels: true } },
      members: {
        where: { userId: session.user.id },
        select: { id: true },
      },
    },
  });

  if (!server) {
    return NextResponse.json({ error: "招待リンクが無効か、有効期限が切れています" }, { status: 404 });
  }

  const { members, ...preview } = server;
  return NextResponse.json({
    ...preview,
    alreadyMember: members.length > 0,
    ...(inviteExpired ? { inviteExpired: true } : {}),
    // 期限付き招待の場合のみ有効期限・残り回数を返す
    ...(effectiveResolved.inviteId
      ? {
          inviteExpiresAt: effectiveResolved.expiresAt,
          inviteUsesLeft: effectiveResolved.maxUses === null ? null : Math.max(0, effectiveResolved.maxUses - effectiveResolved.uses),
        }
      : {}),
  });
}

export async function POST(_: Request, context: { params: Promise<{ code: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) {
    return NextResponse.json({ error: "未認証" }, { status: 401 });
  }

  // C6: 招待参加に制限がなかった。ユーザー単位 10 回/10 分。
  if (await checkRateLimited(`invite:join:user:${session.user.id}`, 10, 10 * 60_000)) {
    return NextResponse.json({ error: "参加の試行回数が多すぎます。しばらくしてからお試しください" }, { status: 429 });
  }

  const resolved = await resolveInvite(params.code);
  if (!resolved) {
    return NextResponse.json({ error: "招待リンクが無効か、有効期限が切れています" }, { status: 404 });
  }
  const server = { id: resolved.serverId };

  const banned = await prisma.serverBan.findUnique({
    where: { serverId_userId: { serverId: server.id, userId: session.user.id } },
  });
  if (banned) {
    return NextResponse.json({ error: "このサーバーへの参加が制限されています" }, { status: 403 });
  }

  const existing = await prisma.serverMember.findUnique({
    where: { userId_serverId: { userId: session.user.id, serverId: server.id } },
  });
  if (!existing) {
    // 期限付き招待は uses を先に加算し、上限到達時は参加させない。
    // updateMany の where に uses < maxUses を入れることで同時参加でも
    // 上限を超えない。既にメンバーの場合は加算しない (再参加時の二重加算防止)。
    if (resolved.inviteId && resolved.maxUses !== null) {
      const claimed = await prisma.serverInvite.updateMany({
        where: { id: resolved.inviteId, uses: { lt: resolved.maxUses } },
        data: { uses: { increment: 1 } },
      });
      if (claimed.count === 0) {
        return NextResponse.json({ error: "この招待の利用回数上限に達しました" }, { status: 410 });
      }
    } else if (resolved.inviteId) {
      await prisma.serverInvite.update({
        where: { id: resolved.inviteId },
        data: { uses: { increment: 1 } },
      });
    }
    // 新規参加は未分類の末尾に追加する (既定値 0 だと並び替え済みの
    // レールで先頭に割り込んでしまう)。
    // #42: uses の加算後に create が P2002 で失敗すると uses だけ消費
    // されるため、upsert 化して参加を保証する (加算はこの直前で済み)。
    const created = await prisma.serverMember.upsert({
      where: { userId_serverId: { userId: session.user.id, serverId: server.id } },
      update: {},
      create: { userId: session.user.id, serverId: server.id, role: "member", position: await nextServerPosition(session.user.id, null) },
    });
    // #3: 招待参加時にも @everyone ロールを付与する。
    const everyoneRole = await prisma.role.findFirst({
      where: { serverId: server.id, isEveryone: true },
      select: { id: true },
    });
    if (everyoneRole) {
      await prisma.serverMemberRole.upsert({
        where: { serverMemberId_roleId: { serverMemberId: created.id, roleId: everyoneRole.id } },
        update: {},
        create: { serverMemberId: created.id, roleId: everyoneRole.id },
      });
    }
    await sendWelcomeMessage(server.id, session.user.id);
    // 既存メンバーの一覧と、参加者本人のサーバーレールにリアルタイム反映する
    pushServerEvent(server.id, "server:member-update", { action: "joined", memberId: created.id, userId: session.user.id });
    pushUserEvent(session.user.id, "server:list-changed", { action: "joined", serverId: server.id });
  }

  return NextResponse.json({ ok: true, serverId: server.id });
}
