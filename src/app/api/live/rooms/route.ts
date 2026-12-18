import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { randomUUID } from "node:crypto";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";
import { getLiveKitConfig, liveKitMissingEnv, liveKitRoomService } from "@/lib/liveKitServer";
import { parseLiveSettings } from "@/lib/liveSettings";
import { isAllowedPostImageUrl } from "@/lib/imagekitUrl";
import { countLiveViewers, LIVE_STARTING_TTL_MS, shouldEndHostAbsentStream, shouldPromoteLiveStream, withTimeout } from "@/lib/liveStreamState";
import { ensureLiveArchiveStarted, stopLiveArchiveForStream } from "@/lib/liveArchive";

const creatorSelect = { id: true, username: true, displayName: true, avatarUrl: true, isVerified: true, isPrivate: true } as const;

export async function GET() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const viewerId = session.user.id;
  if (isRateLimited(`live-list:${viewerId}`, 60, 60_000)) {
    return NextResponse.json({ error: "配信一覧の取得回数が多すぎます" }, { status: 429 });
  }
  // 開始前・予約済みの期限切れ整理は1回の UPDATE にまとめる。
  // 以前は一覧を開くたびに直列で2回 UPDATE しており、一覧APIの待ち時間と
  // DB往復が無駄に増えていた。条件・更新内容は従来と同じ。
  const now = new Date();
  await prisma.liveStream.updateMany({
    where: {
      OR: [
        { status: "starting", createdAt: { lt: new Date(now.getTime() - LIVE_STARTING_TTL_MS) } },
        { status: "scheduled", scheduledAt: { lt: new Date(now.getTime() - 24 * 60 * 60_000) } },
      ],
    },
    data: { status: "ended", endedAt: now },
  }).catch(() => undefined);
  const rows = await prisma.liveStream.findMany({
    // 自分の開始前配信も出す（作成後に一覧へ戻っても迷子にならない）。
    // 他人の開始前配信も「照合のために」取得する: webhook が届かず starting のまま
    // 固まった配信を、閲覧者の一覧取得で live へ昇格できるようにする（表示は昇格後のみ）。
    where: { OR: [
      { status: "live" }, { status: "starting" },
      { status: "scheduled", scheduledAt: { gt: new Date(Date.now() - 24 * 60 * 60_000) } },
    ] },
    orderBy: [{ startedAt: { sort: "desc", nulls: "last" } }, { scheduledAt: "asc" }],
    // 非公開・ブロック等で除外される行に枠を取られないよう多めに取り、表示は後で40件に絞る
    take: 120,
    include: { creator: { select: creatorSelect }, _count: { select: { messages: true } } },
  });
  const ownerIds = [...new Set(rows.map((s) => s.creatorId).filter((id) => id !== viewerId))];
  const [follows, blocks, bans] = await Promise.all([
    ownerIds.length ? prisma.follow.findMany({ where: { followerId: viewerId, followingId: { in: ownerIds } }, select: { followingId: true } }) : Promise.resolve([]),
    ownerIds.length ? prisma.block.findMany({
      where: { OR: [{ blockerId: viewerId, blockedId: { in: ownerIds } }, { blockerId: { in: ownerIds }, blockedId: viewerId }] },
      select: { blockerId: true, blockedId: true },
    }) : Promise.resolve([]),
    ownerIds.length ? prisma.liveStreamBan.findMany({
      where: { userId: viewerId, creatorId: { in: ownerIds }, until: null }, select: { creatorId: true },
    }).catch(() => []) : Promise.resolve([]),
  ]);
  const followedIds = new Set(follows.map((f) => f.followingId));
  const blockedIds = new Set([...blocks.flatMap((b) => [b.blockerId, b.blockedId]), ...bans.map((b) => b.creatorId)]);
  const visible = rows.filter((s) => {
    if (s.creatorId === viewerId) return true;
    if (blockedIds.has(s.creatorId)) return false;
    return (!s.creator.isPrivate && s.visibility === "public") || followedIds.has(s.creatorId);
  });
  const service = liveKitRoomService();
  // APIレスポンスは最大40件なので、LiveKit照会も先頭40候補に限定する。
  // DBでは可視性フィルタ用に120件取得するが、全件に listParticipants を
  // 発行すると一覧を開くたびに最大120回の外部API呼び出しが発生していた。
  // 可視性判定は既に完了しており、visible はDBの並び順を維持している。
  const reconcileCandidates = visible.slice(0, 40);
  const reconciled = await Promise.all(reconcileCandidates.map(async (s) => {
    let viewerCount = 0;
    let status = s.status;
    let startedAt = s.startedAt;
    if (service && s.status !== "scheduled") {
      try {
        // LiveKit が固まっても一覧全体を巻き込まないよう上限時間を付ける
        const participants = await withTimeout(service.listParticipants(s.roomName), 4000);
        const identities = participants.map((p) => p.identity);
        viewerCount = countLiveViewers(identities, s.creatorId, s.coHostIds);
        // 映像が届いているのに starting のまま (webhook 未着・開始PATCH失敗) なら昇格させる
        if (shouldPromoteLiveStream(status, participants, s.creatorId)) {
          status = "live"; startedAt = startedAt ?? new Date();
          await prisma.liveStream.updateMany({
            where: { id: s.id, status: "starting" },
            data: { status: "live", startedAt },
          }).catch(() => undefined);
          void ensureLiveArchiveStarted(s.id).catch(() => undefined);
        } else if (shouldEndHostAbsentStream(s.id, status, identities, s.creatorId)) {
          // 配信者が居ないまま猶予を超えた配信は録画も停止して一覧から消す。
          await stopLiveArchiveForStream(s.id);
          await prisma.liveStream.updateMany({
            where: { id: s.id, status: "live" },
            data: { status: "ended", endedAt: new Date() },
          }).catch(() => undefined);
          return null;
        }
      } catch { /* LiveKit一時障害時も一覧は表示する */ }
    }
    return {
      id: s.id, title: s.title, description: s.description, visibility: s.visibility, status,
      category: s.category, thumbnailUrl: s.thumbnailUrl, tags: s.tags,
      chatEnabled: s.chatEnabled, captionsDefault: s.captionsDefault, archiveEnabled: s.archiveEnabled,
      isMine: s.creatorId === viewerId, likeCount: s.likeCount,
      startedAt, scheduledAt: s.scheduledAt,
      creator: { id: s.creator.id, username: s.creator.username, displayName: s.creator.displayName, avatarUrl: s.creator.avatarUrl, isVerified: s.creator.isVerified },
      viewerCount, messageCount: s._count.messages,
    };
  }));
  // 開始前 (starting) の他人の配信は、昇格できなかった限り一覧に出さない
  const streams = reconciled
    .filter((s) => s !== null && (s.status !== "starting" || s.isMine))
    .slice(0, 40);
  return NextResponse.json({ streams, configured: !!getLiveKitConfig(), missingEnv: liveKitMissingEnv() }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  if (!getLiveKitConfig()) return NextResponse.json({ error: "ライブ配信サービスが未設定です。管理者がLiveKit環境変数を設定してください", missingEnv: liveKitMissingEnv() }, { status: 503 });
  if (isRateLimited(`live-create:${session.user.id}`, 3, 60 * 60_000)) {
    return NextResponse.json({ error: "配信の作成回数が多すぎます。しばらく待ってください" }, { status: 429 });
  }
  let body: any;
  try { body = await parseJsonBody(req); }
  catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストが大きすぎます" }, { status: 413 });
    return NextResponse.json({ error: "入力を読み取れませんでした" }, { status: 400 });
  }
  const parsed = parseLiveSettings(body);
  if (parsed.ok === false) return NextResponse.json({ error: parsed.error }, { status: 400 });
  const settings = parsed.value;
  if (settings.thumbnailUrl && !isAllowedPostImageUrl(settings.thumbnailUrl, { requireImageExtension: true })) {
    return NextResponse.json({ error: "サムネイルはアップロードした画像だけ使えます" }, { status: 400 });
  }
  let scheduledAt: Date | null = null;
  if (body?.scheduledAt) {
    scheduledAt = new Date(body.scheduledAt);
    const ahead = scheduledAt.getTime() - Date.now();
    if (!(ahead > 0 && ahead <= 30 * 24 * 60 * 60_000)) {
      return NextResponse.json({ error: "予約日時は現在より後、30日以内で指定してください" }, { status: 400 });
    }
    const count = await prisma.liveStream.count({ where: { creatorId: session.user.id, status: "scheduled" } });
    if (count >= 5) return NextResponse.json({ error: "予約は5件までです" }, { status: 409 });
  }
  // 期限切れの開始前配信が新規作成を塞がないよう先に片付ける
  await prisma.liveStream.updateMany({
    where: { creatorId: session.user.id, status: "starting", createdAt: { lt: new Date(Date.now() - LIVE_STARTING_TTL_MS) } },
    data: { status: "ended", endedAt: new Date() },
  }).catch(() => undefined);
  const active = await prisma.liveStream.findFirst({ where: { creatorId: session.user.id, status: { in: ["starting", "live"] } }, select: { id: true } });
  if (active && !scheduledAt) return NextResponse.json({ error: "配信中のルームがあります。先に終了してください" }, { status: 409 });
  try {
    const stream = await prisma.liveStream.create({
      data: {
        roomName: `xcord-${randomUUID()}`, title: settings.title,
        description: settings.description || null, visibility: settings.visibility,
        category: settings.category, thumbnailUrl: settings.thumbnailUrl, tags: settings.tags,
        chatEnabled: settings.chatEnabled, captionsDefault: settings.captionsDefault,
        archiveEnabled: settings.archiveEnabled,
        archiveStatus: settings.archiveEnabled ? "waiting" : "disabled",
        status: scheduledAt ? "scheduled" : "starting", scheduledAt, creatorId: session.user.id,
      },
      select: { id: true },
    });
    return NextResponse.json(stream, { status: 201, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    // The partial unique index closes the race between the active-stream read and insert.
    if (typeof error === "object" && error !== null && "code" in error && error.code === "P2002") {
      return NextResponse.json({ error: "配信中のルームがあります。先に終了してください" }, { status: 409 });
    }
    throw error;
  }
}
