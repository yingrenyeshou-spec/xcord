import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { getStageContext, buildStageState, broadcastStageSpeakers } from "@/lib/stage";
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

  const body = await req.json().catch(() => ({}));
  const targetId = typeof body?.userId === "string" ? body.userId : "";
  if (!targetId) return NextResponse.json({ error: "userId が必要です" }, { status: 400 });
  const targetMember = await prisma.serverMember.findUnique({
    where: { userId_serverId: { userId: targetId, serverId: params.id } },
  });
  if (!targetMember) return NextResponse.json({ error: "メンバーが見つかりません" }, { status: 404 });

  await prisma.stageSpeaker.upsert({
    where: { channelId_userId: { channelId: params.channelId, userId: targetId } },
    create: { channelId: params.channelId, userId: targetId, promotedById: me },
    update: {},
  });
  lowerHand(params.channelId, targetId);
  await broadcastStageSpeakers(params.id, params.channelId, ctx.server.ownerId);

  const state = await buildStageState(params.id, params.channelId, ctx.server.ownerId, me, {
    isOwner: ctx.isOwner,
    isModerator: ctx.isModerator,
  });
  return NextResponse.json(state);
}
