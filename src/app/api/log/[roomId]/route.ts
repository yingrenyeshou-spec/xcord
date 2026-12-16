import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";
import { logImageUrlSchema, hasVideoExtension } from "@/lib/validation";
import { hasImageExtension } from "@/lib/imagekitUrl";
import { jstDayKey, jstDayStart, jstHourSlot, isValidDayKey, LOG_CLIP_MAX_CAPTION, logMemberSelect, LOG_ROOM_MAX_MEMBERS } from "@/lib/dayLog";

async function requireMember(roomId: string, meId: string) {
  return prisma.logRoomMember.findUnique({
    where: { roomId_userId: { roomId, userId: meId } },
    select: { id: true },
  });
}

// GET ?day=YYYY-MM-DD : その日のクリップ (時間順) + メンバー
export async function GET(req: Request, { params }: { params: Promise<{ roomId: string }> }) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const meId = session.user.id;
  // 2026-12-15 連続スイープ 0141 #7: GET に 30回/分の RL (認可DBより前)。
  if (isRateLimited(`log-room:get:${meId}`, 30, 60_000)) {
    return NextResponse.json({ error: "操作が多すぎます。少し待ってください" }, { status: 429 });
  }
  const { roomId } = await params;
  if (!(await requireMember(roomId, meId))) return NextResponse.json({ error: "参加していません" }, { status: 403 });
  const url = new URL(req.url);
  const dayParam = url.searchParams.get("day");
  const dayKey = isValidDayKey(dayParam) ? dayParam : jstDayKey(new Date());
  const start = jstDayStart(dayKey);
  const end = new Date(start.getTime() + 24 * 60 * 60_000);
  const [room, clips] = await Promise.all([
    prisma.logRoom.findUnique({
      where: { id: roomId },
      // 2026-12-15 連続スイープ 0141 #7: メンバー include に上限 (参加上限と同数)。
      include: { members: { include: { user: { select: logMemberSelect } }, orderBy: { joinedAt: "asc" }, take: LOG_ROOM_MAX_MEMBERS } },
    }),
    prisma.logClip.findMany({
      where: { roomId, slotAt: { gte: start, lt: end } },
      include: { author: { select: logMemberSelect } },
      orderBy: [{ slotAt: "asc" }, { createdAt: "asc" }],
      take: 500,
    }),
  ]);
  if (!room) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  return NextResponse.json({
    room: {
      id: room.id, name: room.name, inviteCode: room.inviteCode,
      isOwner: room.ownerId === meId, members: room.members.map((m) => m.user),
    },
    dayKey,
    clips: clips.map((c) => ({
      id: c.id, mediaUrl: c.mediaUrl, mediaType: c.mediaType, caption: c.caption,
      slotAt: c.slotAt, createdAt: c.createdAt, author: c.author, isMine: c.authorId === meId,
    })),
  });
}

// POST: 今の時間枠にクリップを残す {mediaUrl, mediaType, caption}
// 同じ枠に既にあれば差し替え (撮り直し)。
export async function POST(req: Request, { params }: { params: Promise<{ roomId: string }> }) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const meId = session.user.id;
  const { roomId } = await params;
  if (isRateLimited(`log-clip:create:${meId}`, 30, 10 * 60_000)) {
    return NextResponse.json({ error: "多すぎます" }, { status: 429 });
  }
  if (!(await requireMember(roomId, meId))) return NextResponse.json({ error: "参加していません" }, { status: 403 });
  let body: any;
  try { body = await parseJsonBody(req); }
  catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "大きすぎます" }, { status: 413 });
    throw e;
  }
  const media = logImageUrlSchema.safeParse(body?.mediaUrl);
  if (!media.success) return NextResponse.json({ error: "メディアを確認してください" }, { status: 400 });
  const mediaType = body?.mediaType === "image" ? "image" : "video";
  // 2026-12-16 連続スイープ 0941 #7: mediaType と拡張子を照合する。
  if (mediaType === "image" ? !hasImageExtension(media.data) : !hasVideoExtension(media.data)) {
    return NextResponse.json({ error: "メディアを確認してください" }, { status: 400 });
  }
  const caption = typeof body?.caption === "string" ? body.caption.trim().slice(0, LOG_CLIP_MAX_CAPTION) || null : null;
  const slotAt = jstHourSlot(new Date());
  const clip = await prisma.logClip.upsert({
    where: { roomId_authorId_slotAt: { roomId, authorId: meId, slotAt } },
    create: { roomId, authorId: meId, mediaUrl: media.data, mediaType, caption, slotAt },
    update: { mediaUrl: media.data, mediaType, caption },
  });
  await prisma.logRoom.update({ where: { id: roomId }, data: { updatedAt: new Date() } }).catch(() => {});
  return NextResponse.json({ clip: { id: clip.id, slotAt: clip.slotAt } });
}

// DELETE: ルームから抜ける (オーナーが抜けたら最古メンバーへ譲渡、誰もいなければ削除)
export async function DELETE(_req: Request, { params }: { params: Promise<{ roomId: string }> }) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const meId = session.user.id;
  // 2026-12-15 連続スイープ 0941 A #4-1: 退出 DELETE に RL が無く、
  // 不存在ルームへの連打でも毎回 DB を引けた (GET/POST/クリップ削除
  // には RL あり)。あわせてメンバー全件 include (take なし) をやめ、
  // 参加確認・残人数・譲渡先だけを引く。
  if (isRateLimited(`log-room:leave:${meId}`, 30, 10 * 60_000)) {
    return NextResponse.json({ error: "多すぎます" }, { status: 429 });
  }
  const { roomId } = await params;
  const room = await prisma.logRoom.findUnique({
    where: { id: roomId },
    select: { ownerId: true },
  });
  if (!room || !(await requireMember(roomId, meId))) {
    return NextResponse.json({ error: "参加していません" }, { status: 403 });
  }
  const memberCount = await prisma.logRoomMember.count({ where: { roomId } });
  if (memberCount <= 1) {
    await prisma.logRoom.delete({ where: { id: roomId } });
  } else {
    if (room.ownerId === meId) {
      const oldest = await prisma.logRoomMember.findFirst({
        where: { roomId, userId: { not: meId } },
        orderBy: { joinedAt: "asc" },
        select: { userId: true },
      });
      if (oldest) {
        await prisma.logRoom.update({ where: { id: roomId }, data: { ownerId: oldest.userId } });
      }
    }
    await prisma.logRoomMember.delete({ where: { roomId_userId: { roomId, userId: meId } } });
  }
  return NextResponse.json({ ok: true });
}
