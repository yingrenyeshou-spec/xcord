import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { randomUUID } from "node:crypto";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";
import { getLiveKitConfig, liveKitMissingEnv, liveKitRoomService } from "@/lib/liveKitServer";

const creatorSelect = { id: true, username: true, displayName: true, avatarUrl: true, isVerified: true, isPrivate: true } as const;

export async function GET() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const viewerId = session.user.id;
  if (isRateLimited(`live-list:${viewerId}`, 20, 60_000)) {
    return NextResponse.json({ error: "配信一覧の取得回数が多すぎます" }, { status: 429 });
  }
  const rows = await prisma.liveStream.findMany({
    where: { status: "live" },
    orderBy: { startedAt: "desc" },
    take: 40,
    include: { creator: { select: creatorSelect }, _count: { select: { messages: true } } },
  });
  const ownerIds = [...new Set(rows.map((s) => s.creatorId).filter((id) => id !== viewerId))];
  const [follows, blocks] = await Promise.all([
    ownerIds.length ? prisma.follow.findMany({ where: { followerId: viewerId, followingId: { in: ownerIds } }, select: { followingId: true } }) : Promise.resolve([]),
    ownerIds.length ? prisma.block.findMany({
      where: { OR: [{ blockerId: viewerId, blockedId: { in: ownerIds } }, { blockerId: { in: ownerIds }, blockedId: viewerId }] },
      select: { blockerId: true, blockedId: true },
    }) : Promise.resolve([]),
  ]);
  const followedIds = new Set(follows.map((f) => f.followingId));
  const blockedIds = new Set(blocks.flatMap((b) => [b.blockerId, b.blockedId]));
  const visible = rows.filter((s) => {
    if (s.creatorId === viewerId) return true;
    if (blockedIds.has(s.creatorId)) return false;
    return (!s.creator.isPrivate && s.visibility === "public") || followedIds.has(s.creatorId);
  });
  const service = liveKitRoomService();
  const streams = await Promise.all(visible.map(async (s) => {
    let viewerCount = 0;
    if (service) {
      try {
        const participants = await service.listParticipants(s.roomName);
        viewerCount = participants.filter((p) => p.identity !== s.creatorId).length;
      } catch { /* LiveKit一時障害時も一覧は表示する */ }
    }
    return {
      id: s.id, title: s.title, description: s.description, visibility: s.visibility,
      startedAt: s.startedAt,
      creator: { id: s.creator.id, username: s.creator.username, displayName: s.creator.displayName, avatarUrl: s.creator.avatarUrl, isVerified: s.creator.isVerified },
      viewerCount, messageCount: s._count.messages,
    };
  }));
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
  const title = typeof body?.title === "string" ? body.title.trim() : "";
  const description = typeof body?.description === "string" ? body.description.trim() : "";
  const visibility = body?.visibility === "followers" ? "followers" : "public";
  if (!title || title.length > 100) return NextResponse.json({ error: "タイトルは1〜100文字で入力してください" }, { status: 400 });
  if (description.length > 500) return NextResponse.json({ error: "説明は500文字以内で入力してください" }, { status: 400 });
  const active = await prisma.liveStream.findFirst({ where: { creatorId: session.user.id, status: { in: ["starting", "live"] } }, select: { id: true } });
  if (active) return NextResponse.json({ error: "配信中のルームがあります。先に終了してください" }, { status: 409 });
  try {
    const stream = await prisma.liveStream.create({
      data: { roomName: `xcord-${randomUUID()}`, title, description: description || null, visibility, status: "starting", creatorId: session.user.id },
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
