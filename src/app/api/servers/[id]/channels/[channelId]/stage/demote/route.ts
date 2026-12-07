import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { getStageContext, buildStageState, broadcastStageSpeakers } from "@/lib/stage";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";
import { lowerHand } from "@/lib/stageHands";

// スピーカーから降格。モデレーター、または本人の「降りる」。
// body: { userId }。オーナー／モデレーターは行が無くても話せるため、
// 行を消してもスピーカーのままになる（返却される state で確認できる）。
export async function POST(req: Request, context: { params: Promise<{ id: string; channelId: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const me = session.user.id;
  if (isRateLimited(`stage:demote:${me}`, 20, 60_000)) {
    return NextResponse.json({ error: "しばらく待ってからもう一度お試しください" }, { status: 429 });
  }
  const ctx = await getStageContext(params.id, params.channelId, me);
  if ("error" in ctx) return NextResponse.json({ error: ctx.error }, { status: ctx.status });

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
  if (targetId !== me && !ctx.isModerator) {
    return NextResponse.json({ error: "権限がありません" }, { status: 403 });
  }

  await prisma.stageSpeaker.deleteMany({
    where: { channelId: params.channelId, userId: targetId },
  });
  lowerHand(params.channelId, targetId);
  await broadcastStageSpeakers(params.id, params.channelId, ctx.server.ownerId);

  const state = await buildStageState(params.id, params.channelId, ctx.server.ownerId, me, {
    isOwner: ctx.isOwner,
    isModerator: ctx.isModerator,
  });
  return NextResponse.json(state);
}
