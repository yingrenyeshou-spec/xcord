import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { canViewLiveArchive, canViewLiveStream } from "@/lib/liveStreamAccess";
import { broadcastLiveEvent, liveKitRoomService } from "@/lib/liveKitServer";
import { parseLiveSettings } from "@/lib/liveSettings";
import { normalizeSlowMode } from "@/lib/liveChatRules";
import { isLiveCoHost, normalizeCoHostIds } from "@/lib/liveCoHosts";
import { isAllowedPostImageUrl } from "@/lib/imagekitUrl";
import { isRateLimited } from "@/lib/rateLimit";
import { ensureLiveArchiveStarted, stopLiveArchiveForStream } from "@/lib/liveArchive";
import { countLiveViewers, liveSharePath, shouldEndHostAbsentStream, shouldPromoteLiveStream, withTimeout } from "@/lib/liveStreamState";

type Ctx = { params: Promise<{ id: string }> };

/** 予約日時の検証。作成時と同じ仕様（現在より後・30日以内）を変更時にも守る。 */
function parseScheduledAt(value: unknown): { ok: true; date: Date } | { ok: false; error: string } {
  if (typeof value !== "string" || !value) return { ok: false, error: "予約日時を指定してください" };
  const date = new Date(value);
  const ahead = date.getTime() - Date.now();
  if (!(ahead > 0 && ahead <= 30 * 24 * 60 * 60_000)) {
    return { ok: false, error: "予約日時は現在より後、30日以内で指定してください" };
  }
  return { ok: true, date };
}
const creatorSelect = { id: true, username: true, displayName: true, avatarUrl: true, isVerified: true, isPrivate: true } as const;

export async function GET(_req: Request, context: Ctx) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  if (isRateLimited(`live-room-detail:${session.user.id}`, 60, 60_000)) {
    return NextResponse.json({ error: "取得回数が多すぎます。少し待ってください" }, { status: 429 });
  }
  const { id } = await context.params;
  const stream = await prisma.liveStream.findUnique({ where: { id }, include: { creator: { select: creatorSelect } } });
  const canView = stream
    ? stream.status === "ended"
      ? await canViewLiveArchive(stream, session.user.id)
      : await canViewLiveStream(stream, session.user.id)
    : false;
  if (!stream || !canView) return NextResponse.json({ error: "配信が見つかりません" }, { status: 404 });
  let viewerCount = 0;
  const service = liveKitRoomService();
  if (service && stream.status !== "ended") {
    try {
      const participants = await withTimeout(service.listParticipants(stream.roomName), 4000);
      const identities = participants.map((p) => p.identity);
      viewerCount = countLiveViewers(identities, stream.creatorId, stream.coHostIds);
      // 映像が届いているのに starting のまま (webhook 未着・開始PATCH失敗) なら昇格させる
      if (shouldPromoteLiveStream(stream.status, participants, stream.creatorId)) {
        stream.status = "live";
        stream.startedAt = stream.startedAt ?? new Date();
        await prisma.liveStream.updateMany({
          where: { id, status: "starting" },
          data: { status: "live", startedAt: stream.startedAt },
        }).catch(() => undefined);
        void ensureLiveArchiveStarted(id).catch(() => undefined);
      } else if (shouldEndHostAbsentStream(id, stream.status, identities, stream.creatorId)) {
        // 配信者が居ないまま猶予を超えたら録画も停止して終了扱いにする。
        await stopLiveArchiveForStream(id);
        stream.status = "ended";
        await prisma.liveStream.updateMany({
          where: { id, status: "live" },
          data: { status: "ended", endedAt: new Date() },
        }).catch(() => undefined);
      }
    } catch { /* LiveKit一時障害でもページを表示する */ }
  }
  const viewerId = session.user.id;
  const coHostRows = stream.coHostIds.length
    ? await prisma.user.findMany({ where: { id: { in: stream.coHostIds } }, select: { id: true, username: true, displayName: true, avatarUrl: true } })
    : [];
  const coHosts = stream.coHostIds.map((cid) => coHostRows.find((u) => u.id === cid)).filter((u): u is NonNullable<typeof u> => !!u);
  const [liked, following, followerCount, messageCount, relatedRows] = await Promise.all([
    prisma.liveStreamLike.findUnique({ where: { streamId_userId: { streamId: id, userId: viewerId } }, select: { id: true } }),
    stream.creatorId === viewerId
      ? Promise.resolve(null)
      : prisma.follow.findUnique({ where: { followerId_followingId: { followerId: viewerId, followingId: stream.creatorId } }, select: { id: true } }),
    prisma.follow.count({ where: { followingId: stream.creatorId } }),
    prisma.liveStreamMessage.count({ where: { streamId: id } }),
    prisma.liveStream.findMany({
      where: { status: "live", id: { not: id } },
      orderBy: [{ likeCount: "desc" }, { startedAt: "desc" }],
      take: 12,
      include: { creator: { select: creatorSelect } },
    }),
  ]);
  // 関連配信は一覧と同じ可視条件（全体公開 or フォロー中、ブロック除外は一覧側で担保済みの簡易版）
  const relatedIds = relatedRows.map((r) => r.creatorId).filter((cid) => cid !== viewerId);
  const [relatedFollows, relatedBlocks] = await Promise.all([
    relatedIds.length ? prisma.follow.findMany({ where: { followerId: viewerId, followingId: { in: relatedIds } }, select: { followingId: true } }) : Promise.resolve([]),
    relatedIds.length ? prisma.block.findMany({
      where: { OR: [{ blockerId: viewerId, blockedId: { in: relatedIds } }, { blockerId: { in: relatedIds }, blockedId: viewerId }] },
      select: { blockerId: true, blockedId: true },
    }) : Promise.resolve([]),
  ]);
  const relatedFollowed = new Set(relatedFollows.map((f) => f.followingId));
  const relatedBlocked = new Set(relatedBlocks.flatMap((b) => [b.blockerId, b.blockedId]));
  const related = relatedRows
    .filter((r) => r.creatorId === viewerId || (!relatedBlocked.has(r.creatorId) && ((!r.creator.isPrivate && r.visibility === "public") || relatedFollowed.has(r.creatorId))))
    .slice(0, 6)
    .map((r) => ({
      id: r.id, title: r.title, category: r.category, thumbnailUrl: r.thumbnailUrl,
      tags: r.tags, likeCount: r.likeCount, startedAt: r.startedAt,
      creator: { id: r.creator.id, username: r.creator.username, displayName: r.creator.displayName, avatarUrl: r.creator.avatarUrl, isVerified: r.creator.isVerified },
    }));
  return NextResponse.json({
    id: stream.id, title: stream.title, description: stream.description, visibility: stream.visibility,
    category: stream.category, thumbnailUrl: stream.thumbnailUrl, tags: stream.tags,
    chatEnabled: stream.chatEnabled, chatSlowModeSec: stream.chatSlowModeSec, captionsDefault: stream.captionsDefault,
    likeCount: stream.likeCount, likedByMe: Boolean(liked),
    isFollowingCreator: Boolean(following), followerCount, messageCount, related,
    status: stream.status, creatorId: stream.creatorId, coHosts,
    isCoHost: isLiveCoHost(stream.coHostIds, viewerId),
    creator: { id: stream.creator.id, username: stream.creator.username, displayName: stream.creator.displayName, avatarUrl: stream.creator.avatarUrl, isVerified: stream.creator.isVerified },
    scheduledAt: stream.scheduledAt,
    pinnedMessage: stream.pinnedMessageId ? await prisma.liveStreamMessage.findFirst({
      where: { id: stream.pinnedMessageId, streamId: id },
      select: { id: true, content: true, user: { select: { username: true, displayName: true } } },
    }) : null,
    createdAt: stream.createdAt, startedAt: stream.startedAt, viewerCount, isHost: stream.creatorId === session.user.id,
    archiveEnabled: stream.archiveEnabled, archiveStatus: stream.archiveStatus, archiveError: stream.archiveError,
    archiveReadyAt: stream.archiveReadyAt,
    sharePath: liveSharePath(stream.id),
  }, { headers: { "Cache-Control": "no-store" } });
}

export async function PATCH(req: Request, context: Ctx) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const { id } = await context.params;
  const stream = await prisma.liveStream.findUnique({ where: { id }, select: { id: true, roomName: true, creatorId: true, status: true, ingressId: true, coHostIds: true, archiveEnabled: true } });
  if (!stream) return NextResponse.json({ error: "配信が見つかりません" }, { status: 404 });
  if (stream.creatorId !== session.user.id) return NextResponse.json({ error: "配信者のみ操作できます" }, { status: 403 });
  if (isRateLimited(`live-room-mutate:${session.user.id}`, 30, 60_000)) {
    return NextResponse.json({ error: "操作が速すぎます。少し待ってください" }, { status: 429 });
  }
  let body: any;
  try { body = await req.json(); } catch { return NextResponse.json({ error: "入力が不正です" }, { status: 400 }); }
  // 予約のキャンセル（予約中のものだけを原子的に終了へ。開始済みを誤って終わらせない）
  if (body?.cancelScheduled === true) {
    if (stream.status !== "scheduled") return NextResponse.json({ error: "予約中の配信ではありません" }, { status: 409 });
    const moved = await prisma.liveStream.updateMany({
      where: { id, status: "scheduled" },
      // 予約キャンセルは録画対象外。waiting のまま一覧に残り続けないよう disabled にする。
      data: { status: "ended", endedAt: new Date(), archiveStatus: "disabled", archiveError: null },
    });
    if (moved.count === 0) return NextResponse.json({ error: "予約中の配信ではありません" }, { status: 409 });
    return NextResponse.json({ id, status: "ended", cancelled: true }, { headers: { "Cache-Control": "no-store" } });
  }
  // 予約日時の変更だけ（設定フォーム全体を送らずに日時だけ変える経路）
  if (body?.scheduledAt !== undefined && body?.settings === undefined) {
    if (stream.status !== "scheduled") return NextResponse.json({ error: "予約中の配信のみ日時を変更できます" }, { status: 409 });
    const parsedAt = parseScheduledAt(body.scheduledAt);
    if (parsedAt.ok === false) return NextResponse.json({ error: parsedAt.error }, { status: 400 });
    const moved = await prisma.liveStream.updateMany({
      where: { id, status: "scheduled" }, data: { scheduledAt: parsedAt.date },
    });
    if (moved.count === 0) return NextResponse.json({ error: "予約中の配信のみ日時を変更できます" }, { status: 409 });
    void broadcastLiveEvent(stream.roomName, { type: "settings", settings: { scheduledAt: parsedAt.date.toISOString() } })
      .catch((err) => console.error("[live.schedule.broadcast] failed", err));
    return NextResponse.json({ id, status: "scheduled", scheduledAt: parsedAt.date }, { headers: { "Cache-Control": "no-store" } });
  }
  // 共同配信者の更新（配信者のみ・終了後は不可）。設定フォームとは別経路にして
  // 既存の設定保存を壊さない。
  if (body?.coHostIds !== undefined) {
    if (stream.status === "ended") return NextResponse.json({ error: "終了済みの配信は編集できません" }, { status: 409 });
    const ids = normalizeCoHostIds(body.coHostIds, stream.creatorId);
    const users = ids.length
      ? await prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, username: true, displayName: true, avatarUrl: true } })
      : [];
    const found = new Set(users.map((u) => u.id));
    if (ids.some((cid) => !found.has(cid))) return NextResponse.json({ error: "存在しないユーザーが含まれています" }, { status: 400 });
    if (ids.length) {
      const blocks = await prisma.block.findFirst({
        where: { OR: [{ blockerId: stream.creatorId, blockedId: { in: ids } }, { blockerId: { in: ids }, blockedId: stream.creatorId }] },
        select: { id: true },
      });
      if (blocks) return NextResponse.json({ error: "ブロック関係のユーザーは共同配信者にできません" }, { status: 400 });
    }
    await prisma.liveStream.update({ where: { id }, data: { coHostIds: ids } });
    const coHosts = ids.map((cid) => users.find((u) => u.id === cid)!);
    // 外された人の送信権限は現トークンの期限まで残るため、接続中なら一度切断する（再接続時は視聴者権限になる）
    const removed = (stream.coHostIds ?? []).filter((cid) => !ids.includes(cid));
    const service = liveKitRoomService();
    if (service && removed.length) {
      await Promise.all(removed.map((cid) =>
        service.removeParticipant(stream.roomName, cid)
          .catch(() => undefined)));
    }
    void broadcastLiveEvent(stream.roomName, { type: "settings", settings: { coHosts } })
      .catch((err) => console.error("[live.cohosts.broadcast] failed", err));
    return NextResponse.json({ coHosts }, { headers: { "Cache-Control": "no-store" } });
  }
  // ライブ詳細設定の更新（配信前・配信中どちらでも可。終了後は不可）
  if (body?.settings !== undefined) {
    if (stream.status === "ended") return NextResponse.json({ error: "終了済みの配信は編集できません" }, { status: 409 });
    if (isRateLimited(`live-settings:${session.user.id}`, 30, 60_000)) {
      return NextResponse.json({ error: "設定の更新が速すぎます。少し待ってください" }, { status: 429 });
    }
    const parsed = parseLiveSettings(body.settings);
    if (parsed.ok === false) return NextResponse.json({ error: parsed.error }, { status: 400 });
    const settings = parsed.value;
    if (stream.status !== "starting" && stream.status !== "scheduled" && settings.archiveEnabled !== stream.archiveEnabled) {
      return NextResponse.json({ error: "アーカイブ設定は配信開始前のみ変更できます" }, { status: 409 });
    }
    if (settings.thumbnailUrl && !isAllowedPostImageUrl(settings.thumbnailUrl, { requireImageExtension: true })) {
      return NextResponse.json({ error: "サムネイルはアップロードした画像だけ使えます" }, { status: 400 });
    }
    // 設定と一緒に予約日時も変えられる（予約中のみ・作成時と同じ30日以内の検証）
    let scheduledAt: Date | undefined;
    if (body.scheduledAt !== undefined) {
      if (stream.status !== "scheduled") return NextResponse.json({ error: "予約中の配信のみ日時を変更できます" }, { status: 409 });
      const parsedAt = parseScheduledAt(body.scheduledAt);
      if (parsedAt.ok === false) return NextResponse.json({ error: parsedAt.error }, { status: 400 });
      scheduledAt = parsedAt.date;
    }
    const updated = await prisma.liveStream.update({
      where: { id },
      data: {
        ...(scheduledAt ? { scheduledAt } : {}),
        title: settings.title, description: settings.description || null,
        visibility: settings.visibility, category: settings.category,
        thumbnailUrl: settings.thumbnailUrl, tags: settings.tags,
        chatEnabled: settings.chatEnabled, captionsDefault: settings.captionsDefault,
        // Metadata edits during LIVE must not reset an active Egress recording to "waiting".
        ...(stream.status === "starting" || stream.status === "scheduled"
          ? {
              archiveEnabled: settings.archiveEnabled,
              archiveStatus: settings.archiveEnabled ? "waiting" : "disabled",
            }
          : {}),
      },
      select: {
        id: true, title: true, description: true, visibility: true, category: true,
        thumbnailUrl: true, tags: true, chatEnabled: true, captionsDefault: true,
        archiveEnabled: true, archiveStatus: true, status: true, scheduledAt: true,
      },
    });
    // 視聴中の画面にも即反映する
    void broadcastLiveEvent(stream.roomName, { type: "settings", settings: updated })
      .catch((err) => console.error("[live.settings.broadcast] failed", err));
    return NextResponse.json(updated, { headers: { "Cache-Control": "no-store" } });
  }
  // スローモードだけを素早く切り替える (配信中のチャット画面から)。
  if (body?.chatSlowModeSec !== undefined) {
    if (stream.status === "ended") return NextResponse.json({ error: "終了済みの配信は編集できません" }, { status: 409 });
    const sec = normalizeSlowMode(body.chatSlowModeSec);
    if (Number(body.chatSlowModeSec) !== sec) return NextResponse.json({ error: "スローモードの秒数が不正です" }, { status: 400 });
    const updated = await prisma.liveStream.update({ where: { id }, data: { chatSlowModeSec: sec }, select: { id: true, chatSlowModeSec: true } });
    void broadcastLiveEvent(stream.roomName, { type: "settings", settings: { chatSlowModeSec: sec } })
      .catch((err) => console.error("[live.slowmode.broadcast] failed", err));
    return NextResponse.json(updated, { headers: { "Cache-Control": "no-store" } });
  }
  if (body?.status === "starting") {
    if (stream.status !== "scheduled") return NextResponse.json({ error: "予約中の配信ではありません" }, { status: 409 });
    const active = await prisma.liveStream.findFirst({ where: { creatorId: stream.creatorId, status: { in: ["starting", "live"] } }, select: { id: true } });
    if (active) return NextResponse.json({ error: "配信中のルームがあります。先に終了してください" }, { status: 409 });
    // 開始前の期限は createdAt から数えるので、ここで起点を今にする。
    // 予約中のものだけを原子的に遷移させる（終了済みの復活・並行開始の500防止）。
    try {
      const moved = await prisma.liveStream.updateMany({
        where: { id, status: "scheduled" }, data: { status: "starting", createdAt: new Date() },
      });
      if (moved.count === 0) return NextResponse.json({ error: "予約中の配信ではありません" }, { status: 409 });
    } catch (error) {
      if (typeof error === "object" && error !== null && "code" in error && error.code === "P2002") {
        return NextResponse.json({ error: "配信中のルームがあります。先に終了してください" }, { status: 409 });
      }
      throw error;
    }
    return NextResponse.json({ id, status: "starting" });
  }
  if (body?.status === "live") {
    if (stream.status === "scheduled") return NextResponse.json({ error: "先に配信準備を始めてください" }, { status: 409 });
    if (stream.status === "ended") return NextResponse.json({ error: "終了済みの配信は再開できません" }, { status: 409 });
    const updated = await prisma.liveStream.update({
      where: { id },
      data: { status: "live", startedAt: stream.status === "starting" ? new Date() : undefined },
      select: { id: true, status: true, startedAt: true },
    });
    void ensureLiveArchiveStarted(id).catch(() => undefined);
    return NextResponse.json(updated);
  }
  if (body?.status === "ended") {
    if (stream.status === "ended") return NextResponse.json({ id: stream.id, status: "ended" });
    await stopLiveArchiveForStream(id);
    const updated = await prisma.liveStream.update({
      where: { id },
      data: { status: "ended", endedAt: new Date() },
      select: { id: true, status: true, endedAt: true },
    });
    const service = liveKitRoomService();
    if (service) {
      void service.deleteRoom(stream.roomName).catch((err) => console.error("[live.end] room cleanup failed", err));
    }
    return NextResponse.json(updated);
  }
  return NextResponse.json({ error: "状態が不正です" }, { status: 400 });
}

export async function DELETE(_req: Request, context: Ctx) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const { id } = await context.params;
  const stream = await prisma.liveStream.findUnique({ where: { id }, select: { id: true, roomName: true, creatorId: true, ingressId: true, status: true } });
  if (!stream) return NextResponse.json({ error: "配信が見つかりません" }, { status: 404 });
  if (stream.creatorId !== session.user.id) return NextResponse.json({ error: "配信者のみ操作できます" }, { status: 403 });
  if (isRateLimited(`live-room-mutate:${session.user.id}`, 30, 60_000)) {
    return NextResponse.json({ error: "操作が速すぎます。少し待ってください" }, { status: 429 });
  }
  if (stream.status === "ended") return NextResponse.json({ ok: true });
  await stopLiveArchiveForStream(id);
  await prisma.liveStream.update({ where: { id }, data: { status: "ended", endedAt: new Date() } });
  const service = liveKitRoomService();
  if (service) {
    void service.deleteRoom(stream.roomName).catch((err) => console.error("[live.end] room cleanup failed", err));
  }
  return NextResponse.json({ ok: true });
}
