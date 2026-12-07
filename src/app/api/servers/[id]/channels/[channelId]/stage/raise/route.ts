import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { hasServerPermission } from "@/lib/permissions";
import { getStageContext, buildStageState, broadcastStageSpeakers } from "@/lib/stage";
import { isUserInVoiceChannel } from "@/lib/voiceRooms";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";
import { raiseHand, lowerHand } from "@/lib/stageHands";

// 挙手する / 手を下げる。自分の挙手が対象。モデレーターは他人の挙手を下げられる。
// body: { action?: "raise" | "lower", userId?: string }
export async function POST(req: Request, context: { params: Promise<{ id: string; channelId: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const me = session.user.id;
  if (isRateLimited(`stage:raise:${me}`, 20, 60_000)) {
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
  const action = body?.action === "lower" ? "lower" : "raise";
  const targetId = typeof body?.userId === "string" && body.userId ? body.userId : me;
  // 他人の挙手はモデレーターだけが下げられる。挙手自体は本人のみ。
  if (targetId !== me && !(action === "lower" && ctx.isModerator)) {
    return NextResponse.json({ error: "権限がありません" }, { status: 403 });
  }

  if (action === "raise") {
    // すでにスピーカー（明示行／オーナー／モデレーター）の挙手は不要。
    const [explicit, targetMember] = await Promise.all([
      prisma.stageSpeaker.findFirst({
        where: { channelId: params.channelId, userId: targetId },
        select: { id: true },
      }),
      targetId === ctx.server.ownerId
        ? null
        : prisma.serverMember.findUnique({
            where: { userId_serverId: { userId: targetId, serverId: params.id } },
            include: { roles: { include: { role: true } } },
          }),
    ]);
    const targetIsModerator =
      targetId === ctx.server.ownerId ||
      (targetMember
        ? hasServerPermission("MANAGE_CHANNELS", {
            isOwner: false,
            roles: targetMember.roles.map((r) => r.role),
          })
        : false);
    if (explicit || targetIsModerator) {
      return NextResponse.json({ error: "すでにスピーカーです" }, { status: 400 });
    }
    // 日次 2026-11-17 #23: 挙手はボイスチャンネル参加者のみ。
    if (!isUserInVoiceChannel(params.channelId, targetId)) {
      return NextResponse.json({ error: "ボイスチャンネルに参加していないと挙手できません" }, { status: 403 });
    }
    raiseHand(params.channelId, targetId);
  } else {
    lowerHand(params.channelId, targetId);
  }

  // 2026-11-23 RT-P1-3: 挙手／下げも昇格・降格と同じく stage:speakers で
  // ライブ配信する。StagePanel は stage:speakers を購読して mutate() する
  // ため、挙手一覧 (raisedHands) を含む state 全体が即時更新される。
  // 挙手した本人の画面は POST の応答 state で即更新される (StagePanel.call)。
  await broadcastStageSpeakers(params.id, params.channelId, ctx.server.ownerId);

  const state = await buildStageState(params.id, params.channelId, ctx.server.ownerId, me, {
    isOwner: ctx.isOwner,
    isModerator: ctx.isModerator,
  });
  return NextResponse.json(state);
}
