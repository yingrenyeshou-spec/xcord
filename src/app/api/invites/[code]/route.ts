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
import { getClientIp } from "@/lib/clientIp";

// 生成コードは8字、バニティコードは英数字+ハイフン3〜32字
// (src/lib/invite-code.ts / servers/[id]/invite の VANITY_CODE_RE)。
// それ以外は DB を引く前に弾く (巨大コードでの照会・総当たりの足切り)。
const INVITE_CODE_RE = /^[A-Za-z0-9-]{3,32}$/;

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

export async function GET(req: Request, context: { params: Promise<{ code: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) {
    return NextResponse.json({ error: "未認証" }, { status: 401 });
  }
  // 2026-12-15 連続スイープ 0941 A #2: プレビュー GET にも RL を付ける。
  // 従来は POST (参加 10回/10分) のみで、GET は無制限にコード照会
  // (最大3クエリ) を繰り返せた。招待ページを開く通常利用は数回/分
  // なので 30回/分 (ユーザー) + 60回/分 (IP) で正規利用は壊れない。
  if (
    (await checkRateLimited(`invite:preview:user:${session.user.id}`, 30, 60_000)) ||
    (await checkRateLimited(`invite:preview:ip:${getClientIp(req.headers)}`, 60, 60_000))
  ) {
    return NextResponse.json({ error: "試行回数が多すぎます。しばらくしてからお試しください" }, { status: 429 });
  }
  if (!INVITE_CODE_RE.test(params.code)) {
    return NextResponse.json({ error: "招待リンクが無効か、有効期限が切れています" }, { status: 404 });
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
  // 形式不正は DB 照会前に弾く (試行枠は上で消費済み)。
  if (!INVITE_CODE_RE.test(params.code)) {
    return NextResponse.json({ error: "招待リンクが無効か、有効期限が切れています" }, { status: 404 });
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
    // 2026-12-15 日次 低優先: 参加サーバー100件上限を招待経路にも付け、
    // チェック (既参加・BAN・上限・招待の有効期限／回数) と書き込み
    // (uses 加算・メンバー作成) をユーザー単位ロックの Tx で原子化する。
    // 従来は uses 加算後に作成が失敗すると uses だけ消費された。
    const joinResult = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`server-join:${session.user.id}`}))`;
      const freshExisting = await tx.serverMember.findUnique({
        where: { userId_serverId: { userId: session.user.id, serverId: server.id } },
        select: { id: true },
      });
      if (freshExisting) return { ok: true as const, memberId: freshExisting.id, already: true };
      const freshBanned = await tx.serverBan.findUnique({
        where: { serverId_userId: { serverId: server.id, userId: session.user.id } },
        select: { id: true },
      });
      if (freshBanned) return { ok: false as const, status: 403, error: "このサーバーへの参加が制限されています" };
      const joinedCount = await tx.serverMember.count({ where: { userId: session.user.id } });
      if (joinedCount >= 100) {
        return { ok: false as const, status: 403, error: "参加できるサーバーは最大100件までです" };
      }
      // 期限付き招待は条件付き更新で uses を確保する (期限切れ・回数上限を
      // Tx 内で再判定し、同時参加でも上限を超えない)。
      if (resolved.inviteId) {
        const now = new Date();
        const claimed = await tx.serverInvite.updateMany({
          where: {
            id: resolved.inviteId,
            AND: [
              { OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
              ...(resolved.maxUses !== null ? [{ uses: { lt: resolved.maxUses } }] : []),
            ],
          },
          data: { uses: { increment: 1 } },
        });
        if (claimed.count === 0) {
          return { ok: false as const, status: 410, error: "この招待の利用回数上限に達しました" };
        }
      }
      // 新規参加は未分類の末尾に追加する (position 採番も Tx 内)。
      const maxPos = await tx.serverMember.aggregate({
        where: { userId: session.user.id, folderId: null },
        _max: { position: true },
      });
      const created = await tx.serverMember.create({
        data: { userId: session.user.id, serverId: server.id, role: "member", position: (maxPos._max.position ?? -1) + 1 },
      });
      // #3: 招待参加時にも @everyone ロールを付与する。
      const everyoneRole = await tx.role.findFirst({
        where: { serverId: server.id, isEveryone: true },
        select: { id: true },
      });
      if (everyoneRole) {
        await tx.serverMemberRole.create({
          data: { serverMemberId: created.id, roleId: everyoneRole.id },
        });
      }
      return { ok: true as const, memberId: created.id, already: false };
    });
    if (!joinResult.ok) {
      return NextResponse.json({ error: joinResult.error }, { status: joinResult.status });
    }
    if (!joinResult.already) {
      await sendWelcomeMessage(server.id, session.user.id);
      // 既存メンバーの一覧と、参加者本人のサーバーレールにリアルタイム反映する
      pushServerEvent(server.id, "server:member-update", { action: "joined", memberId: joinResult.memberId, userId: session.user.id });
      pushUserEvent(session.user.id, "server:list-changed", { action: "joined", serverId: server.id });
    }
  }

  return NextResponse.json({ ok: true, serverId: server.id });
}
