import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { getStageContext, buildStageState } from "@/lib/stage";
import { isRateLimited } from "@/lib/rateLimit";

// ステージの状態。スピーカー（行＋オーナー＋モデレーター）＋挙手＋自分の立場。
export async function GET(_req: Request, context: { params: Promise<{ id: string; channelId: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-12-13 1341 #29f: 状態GETにもレート制限を付ける (60回/分。
  // StagePanel の30秒ポーリングは2回/分で収まる)。
  if (isRateLimited(`stage:get:${session.user.id}`, 60, 60_000)) {
    return NextResponse.json({ error: "操作が多すぎます。少し待ってください" }, { status: 429 });
  }
  const me = session.user.id;
  const ctx = await getStageContext(params.id, params.channelId, me);
  if ("error" in ctx) return NextResponse.json({ error: ctx.error }, { status: ctx.status });
  const state = await buildStageState(params.id, params.channelId, ctx.server.ownerId, me, {
    isOwner: ctx.isOwner,
    isModerator: ctx.isModerator,
  });
  return NextResponse.json(state);
}
