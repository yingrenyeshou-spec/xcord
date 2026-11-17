import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { sendWelcomeMessage } from "@/lib/welcomeMessage";
import { pushServerEvent, pushUserEvent } from "@/lib/realtimeNotify";
import { checkRateLimited } from "@/lib/rateLimitRedis";
import { nextServerPosition } from "@/lib/serverPosition";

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

  // 新規参加は未分類の末尾に追加する。position の既定値 0 のままだと、
  // 並び替え済みのレールで先頭に割り込んでしまう。
  // #42: 同時参加の競合で P2002 の 500 にならないよう upsert 化する。
  const member = await prisma.serverMember.upsert({
    where: { userId_serverId: { userId: session.user.id, serverId: params.id } },
    update: {},
    create: { userId: session.user.id, serverId: params.id, role: "member", position: await nextServerPosition(session.user.id, null) },
  });
  // #3: 参加時に @everyone ロールを付与する。
  const everyoneRole = await prisma.role.findFirst({
    where: { serverId: params.id, isEveryone: true },
    select: { id: true },
  });
  if (everyoneRole) {
    await prisma.serverMemberRole.upsert({
      where: { serverMemberId_roleId: { serverMemberId: member.id, roleId: everyoneRole.id } },
      update: {},
      create: { serverMemberId: member.id, roleId: everyoneRole.id },
    });
  }
  await sendWelcomeMessage(params.id, session.user.id);
  pushServerEvent(params.id, "server:member-update", { action: "joined", memberId: member.id, userId: session.user.id });
  pushUserEvent(session.user.id, "server:list-changed", { action: "joined", serverId: params.id });
  return NextResponse.json({ ok: true });
}
