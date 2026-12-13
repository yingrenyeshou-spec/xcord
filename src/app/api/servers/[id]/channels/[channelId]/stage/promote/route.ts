import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { canViewChannel } from "@/lib/permissions";
import { isUserInVoiceChannel } from "@/lib/voiceRooms";
import { getStageContext, buildStageState, broadcastStageSpeakers } from "@/lib/stage";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";
import { lowerHand } from "@/lib/stageHands";

// スピーカーへ昇格（モデレーターのみ）。body: { userId }
// 昇格は StageSpeaker 行を作る（冪等）。挙手があれば消す。
export async function POST(req: Request, context: { params: Promise<{ id: string; channelId: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const me = session.user.id;
  if (isRateLimited(`stage:promote:${me}`, 20, 60_000)) {
    return NextResponse.json({ error: "しばらく待ってからもう一度お試しください" }, { status: 429 });
  }
  const ctx = await getStageContext(params.id, params.channelId, me);
  if ("error" in ctx) return NextResponse.json({ error: ctx.error }, { status: ctx.status });
  if (!ctx.isModerator) return NextResponse.json({ error: "権限がありません" }, { status: 403 });

  // 2026-12-07 blitz #6: 生 req.json() を parseJsonBody に寄せる (1MB 上限・413)。
  let body: any;
  try {
    body = (await parseJsonBody(req)) ?? {};
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  const targetId = typeof body?.userId === "string" ? body.userId : "";
  if (!targetId) return NextResponse.json({ error: "userId が必要です" }, { status: 400 });
  const targetMember = await prisma.serverMember.findUnique({
    where: { userId_serverId: { userId: targetId, serverId: params.id } },
    include: { roles: { include: { role: true } } },
  });
  if (!targetMember) return NextResponse.json({ error: "メンバーが見つかりません" }, { status: 404 });
  // #23: 昇格対象がこのステージチャンネルを閲覧できるか確認する。
  // （呼び出し元の閲覧権限は getStageContext で確認済み）
  if (!canViewChannel(ctx.channel, {
    isOwner: ctx.server.ownerId === targetId,
    roles: targetMember.roles.map((r) => r.role),
    serverMemberId: targetMember.id,
  })) {
    return NextResponse.json({ error: "このチャンネルを閲覧できないメンバーはスピーカーにできません" }, { status: 403 });
  }
  // #23: 昇格対象がボイスチャンネルに参加しているか確認する。
  if (!isUserInVoiceChannel(params.channelId, targetId)) {
    return NextResponse.json({ error: "ボイスチャンネルに参加していないメンバーはスピーカーにできません" }, { status: 403 });
  }

  // 2026-12-13 連続スイープ 2141 #41: メンバー確認→upsert が非原子的で、
  // キック掃除 (removeStageSpeakerFromServer) の後に upsert が走ると
  // 非メンバーの StageSpeaker 行が復活し、再参加で即スピーカーになった。
  // チャンネル削除掃除との競合でも孤児行が残った。Tx 内で対象メンバー行と
  // チャンネル行を FOR UPDATE でロックしてから再確認＋upsert する:
  // キック／チャンネル削除の DELETE はロック解放まで待ち、その後の掃除
  // (stageSpeaker.deleteMany) がこの行も消すため、どちらが先でも残らない。
  const promoted = await prisma.$transaction(async (tx) => {
    const memberRows = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM "ServerMember" WHERE "userId" = ${targetId} AND "serverId" = ${params.id} FOR UPDATE`;
    if (memberRows.length === 0) return false;
    const channelRows = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM "Channel" WHERE id = ${params.channelId} AND "serverId" = ${params.id} FOR UPDATE`;
    if (channelRows.length === 0) return false;
    await tx.stageSpeaker.upsert({
      where: { channelId_userId: { channelId: params.channelId, userId: targetId } },
      create: { channelId: params.channelId, userId: targetId, promotedById: me },
      update: {},
    });
    return true;
  });
  if (!promoted) return NextResponse.json({ error: "対象が見つかりません" }, { status: 404 });
  lowerHand(params.channelId, targetId);
  await broadcastStageSpeakers(params.id, params.channelId, ctx.server.ownerId);

  const state = await buildStageState(params.id, params.channelId, ctx.server.ownerId, me, {
    isOwner: ctx.isOwner,
    isModerator: ctx.isModerator,
  });
  return NextResponse.json(state);
}
