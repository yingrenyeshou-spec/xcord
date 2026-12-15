import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { sendWelcomeMessage } from "@/lib/welcomeMessage";
import { pushServerEvent, pushUserEvent } from "@/lib/realtimeNotify";
import { checkRateLimited } from "@/lib/rateLimitRedis";

export async function POST(_: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // C6: サーバー参加に制限がなかった。ユーザー単位 10 回/10 分。
  if (await checkRateLimited(`server:join:user:${session.user.id}`, 10, 10 * 60_000)) {
    return NextResponse.json({ error: "参加の試行回数が多すぎます。しばらくしてからお試しください" }, { status: 429 });
  }
  const server = await prisma.server.findUnique({
    where: { id: params.id },
    select: { id: true, isPublic: true },
  });
  if (!server) return NextResponse.json({ error: "見つかりません" }, { status: 404 });

  const existing = await prisma.serverMember.findUnique({
    where: { userId_serverId: { userId: session.user.id, serverId: params.id } },
  });
  if (existing) return NextResponse.json({ ok: true, already: true });

  const banned = await prisma.serverBan.findUnique({
    where: { serverId_userId: { serverId: params.id, userId: session.user.id } },
  });
  if (banned) return NextResponse.json({ error: "このサーバーへの参加が制限されています" }, { status: 403 });

  if (!server.isPublic) {
    return NextResponse.json({ error: "このサーバーへの参加には招待リンクが必要です" }, { status: 403 });
  }

  // 2026-12-15 日次 低優先: 参加サーバー100件上限を作成時だけでなく参加
  // 経路にも付ける。あわせてチェック (既参加・BAN・公開・上限) と書き込みを
  // ユーザー単位ロックの Tx で直列化し、同時参加で上限を超えないようにする。
  // 新規参加は未分類の末尾に追加する (position 採番も Tx 内)。
  const joinResult = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`server-join:${session.user.id}`}))`;
    const freshExisting = await tx.serverMember.findUnique({
      where: { userId_serverId: { userId: session.user.id, serverId: params.id } },
      select: { id: true },
    });
    if (freshExisting) return { ok: true as const, memberId: freshExisting.id, already: true };
    const freshServer = await tx.server.findUnique({
      where: { id: params.id },
      select: { isPublic: true },
    });
    if (!freshServer) return { ok: false as const, status: 404, error: "見つかりません" };
    const freshBanned = await tx.serverBan.findUnique({
      where: { serverId_userId: { serverId: params.id, userId: session.user.id } },
      select: { id: true },
    });
    if (freshBanned) return { ok: false as const, status: 403, error: "このサーバーへの参加が制限されています" };
    if (!freshServer.isPublic) {
      return { ok: false as const, status: 403, error: "このサーバーへの参加には招待リンクが必要です" };
    }
    const joinedCount = await tx.serverMember.count({ where: { userId: session.user.id } });
    if (joinedCount >= 100) {
      return { ok: false as const, status: 403, error: "参加できるサーバーは最大100件までです" };
    }
    const maxPos = await tx.serverMember.aggregate({
      where: { userId: session.user.id, folderId: null },
      _max: { position: true },
    });
    const member = await tx.serverMember.create({
      data: { userId: session.user.id, serverId: params.id, role: "member", position: (maxPos._max.position ?? -1) + 1 },
    });
    // #3: 参加時に @everyone ロールを付与する。
    const everyoneRole = await tx.role.findFirst({
      where: { serverId: params.id, isEveryone: true },
      select: { id: true },
    });
    if (everyoneRole) {
      await tx.serverMemberRole.create({
        data: { serverMemberId: member.id, roleId: everyoneRole.id },
      });
    }
    return { ok: true as const, memberId: member.id, already: false };
  });
  if (!joinResult.ok) {
    return NextResponse.json({ error: joinResult.error }, { status: joinResult.status });
  }
  if (joinResult.already) return NextResponse.json({ ok: true, already: true });
  const member = { id: joinResult.memberId };
  await sendWelcomeMessage(params.id, session.user.id);
  pushServerEvent(params.id, "server:member-update", { action: "joined", memberId: member.id, userId: session.user.id });
  pushUserEvent(session.user.id, "server:list-changed", { action: "joined", serverId: params.id });
  return NextResponse.json({ ok: true });
}
