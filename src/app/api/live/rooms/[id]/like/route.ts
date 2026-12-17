import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { canViewLiveStream } from "@/lib/liveStreamAccess";
import { broadcastLiveEvent } from "@/lib/liveKitServer";
import { emitLiveDockLike } from "@/lib/liveDockRealtime";

type Ctx = { params: Promise<{ id: string }> };

// いいねのトグル。likeCount は行数と常に一致させる（同一Txで増減）。
export async function POST(_req: Request, context: Ctx) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  if (isRateLimited(`live-like:${session.user.id}`, 30, 60_000)) {
    return NextResponse.json({ error: "操作が速すぎます。少し待ってください" }, { status: 429 });
  }
  const { id } = await context.params;
  const stream = await prisma.liveStream.findUnique({
    where: { id },
    include: { creator: { select: { isPrivate: true } } },
  });
  if (!stream || stream.status === "ended" || !(await canViewLiveStream(stream, session.user.id))) {
    return NextResponse.json({ error: "配信が見つかりません" }, { status: 404 });
  }
  const userId = session.user.id;
  const result = await prisma.$transaction(async (tx) => {
    const existing = await tx.liveStreamLike.findUnique({
      where: { streamId_userId: { streamId: id, userId } },
      select: { id: true },
    });
    if (existing) {
      await tx.liveStreamLike.delete({ where: { id: existing.id } });
      const updated = await tx.liveStream.update({
        where: { id },
        data: { likeCount: { decrement: 1 } },
        select: { likeCount: true },
      });
      return { liked: false, likeCount: Math.max(0, updated.likeCount) };
    }
    await tx.liveStreamLike.create({ data: { streamId: id, userId } });
    const updated = await tx.liveStream.update({
      where: { id },
      data: { likeCount: { increment: 1 } },
      select: { likeCount: true },
    });
    return { liked: true, likeCount: updated.likeCount };
  });
  void broadcastLiveEvent(stream.roomName, { type: "like", likeCount: result.likeCount })
    .catch((err) => console.error("[live.like.broadcast] failed", err));
  emitLiveDockLike(id, result.likeCount);
  return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
}
