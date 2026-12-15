import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { canViewLiveStream } from "@/lib/liveStreamAccess";
import { deleteObsIngress, liveKitRoomService } from "@/lib/liveKitServer";

type Ctx = { params: Promise<{ id: string }> };
const creatorSelect = { id: true, username: true, displayName: true, avatarUrl: true, isVerified: true, isPrivate: true } as const;

export async function GET(_req: Request, context: Ctx) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const { id } = await context.params;
  const stream = await prisma.liveStream.findUnique({ where: { id }, include: { creator: { select: creatorSelect } } });
  if (!stream || !(await canViewLiveStream(stream, session.user.id))) return NextResponse.json({ error: "配信が見つかりません" }, { status: 404 });
  let viewerCount = 0;
  const service = liveKitRoomService();
  if (service && stream.status === "live") {
    try {
      const participants = await service.listParticipants(stream.roomName);
      viewerCount = participants.filter((p) => p.identity !== stream.creatorId && p.identity !== `${stream.creatorId}:obs`).length;
    } catch { /* LiveKit一時障害でもページを表示する */ }
  }
  return NextResponse.json({
    id: stream.id, title: stream.title, description: stream.description, visibility: stream.visibility,
    status: stream.status, creatorId: stream.creatorId,
    creator: { id: stream.creator.id, username: stream.creator.username, displayName: stream.creator.displayName, avatarUrl: stream.creator.avatarUrl, isVerified: stream.creator.isVerified },
    createdAt: stream.createdAt, startedAt: stream.startedAt, viewerCount, isHost: stream.creatorId === session.user.id,
  }, { headers: { "Cache-Control": "no-store" } });
}

export async function PATCH(req: Request, context: Ctx) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const { id } = await context.params;
  const stream = await prisma.liveStream.findUnique({ where: { id }, select: { id: true, roomName: true, creatorId: true, status: true, ingressId: true } });
  if (!stream) return NextResponse.json({ error: "配信が見つかりません" }, { status: 404 });
  if (stream.creatorId !== session.user.id) return NextResponse.json({ error: "配信者のみ操作できます" }, { status: 403 });
  let body: any;
  try { body = await req.json(); } catch { return NextResponse.json({ error: "入力が不正です" }, { status: 400 }); }
  if (body?.status === "live") {
    if (stream.status === "ended") return NextResponse.json({ error: "終了済みの配信は再開できません" }, { status: 409 });
    const updated = await prisma.liveStream.update({
      where: { id },
      data: { status: "live", startedAt: stream.status === "starting" ? new Date() : undefined },
      select: { id: true, status: true, startedAt: true },
    });
    return NextResponse.json(updated);
  }
  if (body?.status === "ended") {
    const updated = await prisma.liveStream.update({
      where: { id },
      data: { status: "ended", endedAt: new Date() },
      select: { id: true, status: true, endedAt: true },
    });
    const service = liveKitRoomService();
    if (service) void deleteObsIngress(stream.ingressId); void service.deleteRoom(stream.roomName).catch((err) => console.error("[live.end] room cleanup failed", err));
    return NextResponse.json(updated);
  }
  return NextResponse.json({ error: "状態が不正です" }, { status: 400 });
}

export async function DELETE(_req: Request, context: Ctx) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const { id } = await context.params;
  const stream = await prisma.liveStream.findUnique({ where: { id }, select: { id: true, roomName: true, creatorId: true, ingressId: true } });
  if (!stream) return NextResponse.json({ error: "配信が見つかりません" }, { status: 404 });
  if (stream.creatorId !== session.user.id) return NextResponse.json({ error: "配信者のみ操作できます" }, { status: 403 });
  await prisma.liveStream.update({ where: { id }, data: { status: "ended", endedAt: new Date() } });
  const service = liveKitRoomService();
  if (service) void deleteObsIngress(stream.ingressId); void service.deleteRoom(stream.roomName).catch((err) => console.error("[live.end] room cleanup failed", err));
  return NextResponse.json({ ok: true });
}
