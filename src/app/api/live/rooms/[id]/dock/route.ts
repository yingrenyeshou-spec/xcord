import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { getClientIp } from "@/lib/clientIp";
import { liveKitRoomService } from "@/lib/liveKitServer";
import { countLiveViewers } from "@/lib/liveStreamState";
import { LIVE_DOCK_ENDED_GRACE_MS, verifyLiveDockToken } from "@/lib/liveDockToken";

type Ctx = { params: Promise<{ id: string }> };
const authorSelect = { id: true, username: true, displayName: true, avatarUrl: true, isVerified: true } as const;

// 視聴者数はドックの短いポーリングで毎回 LiveKit へ聞かないよう
// プロセス内で10秒だけキャッシュする。
const viewerCountCache = new Map<string, { count: number; at: number }>();

async function viewerCountFor(roomName: string, creatorId: string, status: string, coHostIds: readonly string[] = []): Promise<number> {
  if (status === "ended") return 0;
  const cached = viewerCountCache.get(roomName);
  if (cached && Date.now() - cached.at < 10_000) return cached.count;
  const service = liveKitRoomService();
  if (!service) return cached?.count ?? 0;
  try {
    const participants = await service.listParticipants(roomName);
    const count = countLiveViewers(participants.map((p) => p.identity), creatorId, coHostIds);
    viewerCountCache.set(roomName, { count, at: Date.now() });
    if (viewerCountCache.size > 500) {
      for (const [key, value] of viewerCountCache) {
        if (Date.now() - value.at >= 60_000) viewerCountCache.delete(key);
      }
    }
    return count;
  } catch {
    return cached?.count ?? 0;
  }
}

// OBSドック専用の読み取りAPI。セッションではなく、配信者が発行した
// 署名付き・期限付き・読み取り専用トークンで認可する。
// 非公開／フォロワー限定配信でも、配信者本人が発行したURLだけが開ける。
export async function GET(req: Request, context: Ctx) {
  const { id } = await context.params;
  const url = new URL(req.url);
  const payload = verifyLiveDockToken(url.searchParams.get("token"));
  if (!payload || payload.streamId !== id) {
    if (isRateLimited(`live-dock-invalid:${getClientIp(req.headers)}`, 30, 60_000)) {
      return NextResponse.json({ error: "取得回数が多すぎます" }, { status: 429 });
    }
    return NextResponse.json(
      { error: "ドックURLが無効か、期限切れです。配信者画面から再発行してください" },
      { status: 401, headers: { "Cache-Control": "no-store" } }
    );
  }
  if (isRateLimited(`live-dock-read:${id}:${payload.version}`, 90, 60_000)) {
    return NextResponse.json({ error: "取得回数が多すぎます" }, { status: 429 });
  }

  const stream = await prisma.liveStream.findUnique({
    where: { id },
    include: { creator: { select: authorSelect } },
  });
  if (
    !stream ||
    stream.creatorId !== payload.creatorId ||
    stream.dockTokenVersion !== payload.version
  ) {
    return NextResponse.json(
      { error: "ドックURLが無効か、再発行されています。配信者画面から新しいURLをコピーしてください" },
      { status: 401, headers: { "Cache-Control": "no-store" } }
    );
  }
  if (
    stream.status === "ended" &&
    stream.endedAt &&
    Date.now() - stream.endedAt.getTime() > LIVE_DOCK_ENDED_GRACE_MS
  ) {
    return NextResponse.json(
      { error: "配信終了から時間が経ったため、このドックURLは期限切れです" },
      { status: 410, headers: { "Cache-Control": "no-store" } }
    );
  }

  const afterText = url.searchParams.get("after");
  const after = afterText ? new Date(afterText) : null;
  if (afterText && Number.isNaN(after?.getTime())) {
    return NextResponse.json({ error: "カーソルが不正です" }, { status: 400 });
  }

  const followSince = stream.startedAt ?? stream.createdAt;
  const [messageRows, followRows, followerCount, viewerCount] = await Promise.all([
    after
      ? prisma.liveStreamMessage.findMany({
          // 同じミリ秒の取りこぼしを避けるため >= で取り、クライアントで重複排除する。
          where: { streamId: id, createdAt: { gte: after } },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
          take: 100,
          include: { user: { select: authorSelect } },
        })
      : prisma.liveStreamMessage.findMany({
          where: { streamId: id },
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          take: 80,
          include: { user: { select: authorSelect } },
        }).then((rows) => rows.reverse()),
    prisma.follow.findMany({
      where: { followingId: stream.creatorId, createdAt: { gte: followSince } },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: 10,
      include: { follower: { select: authorSelect } },
    }),
    prisma.follow.count({ where: { followingId: stream.creatorId } }),
    viewerCountFor(stream.roomName, stream.creatorId, stream.status, stream.coHostIds),
  ]);

  return NextResponse.json(
    {
      stream: {
        id: stream.id,
        title: stream.title,
        status: stream.status,
        chatEnabled: stream.chatEnabled,
        likeCount: stream.likeCount,
        viewerCount,
        followerCount,
        startedAt: stream.startedAt,
        endedAt: stream.endedAt,
        creator: stream.creator,
      },
      messages: messageRows.map((m) => ({
        id: m.id,
        content: m.content,
        createdAt: m.createdAt,
        user: m.user,
      })),
      follows: followRows.reverse().map((f) => ({
        id: `follow:${f.id}`,
        streamId: id,
        hostId: stream.creatorId,
        follower: f.follower,
        followerCount,
        createdAt: f.createdAt,
      })),
      serverTime: new Date().toISOString(),
      expiresAt: new Date(payload.exp).toISOString(),
      readOnly: true,
    },
    { headers: { "Cache-Control": "no-store" } }
  );
}
