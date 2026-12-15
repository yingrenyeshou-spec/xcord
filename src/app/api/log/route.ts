import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";
import { newInviteCode, jstDayKey, jstDayStart, logMemberSelect, LOG_ROOM_MAX_MEMBERS } from "@/lib/dayLog";

// GET: 自分が入っているルーム一覧 (今日の件数つき)
export async function GET() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const meId = session.user.id;
  // 2026-12-15 連続スイープ 0141 #7: GET に 30回/分の RL。
  if (isRateLimited(`log:get:${meId}`, 30, 60_000)) {
    return NextResponse.json({ error: "操作が多すぎます。少し待ってください" }, { status: 429 });
  }
  const todayStart = jstDayStart(jstDayKey(new Date()));
  const rooms = await prisma.logRoom.findMany({
    where: { members: { some: { userId: meId } } },
    include: {
      // 2026-12-15 連続スイープ 0141 #7: メンバー include に上限 (参加上限と同数)。
      members: { include: { user: { select: logMemberSelect } }, orderBy: { joinedAt: "asc" }, take: LOG_ROOM_MAX_MEMBERS },
      _count: { select: { clips: { where: { slotAt: { gte: todayStart } } } } },
    },
    orderBy: { updatedAt: "desc" },
    take: 50,
  });
  return NextResponse.json({
    rooms: rooms.map((r) => ({
      id: r.id, name: r.name, inviteCode: r.inviteCode, ownerId: r.ownerId,
      isOwner: r.ownerId === meId, todayCount: r._count.clips,
      members: r.members.map((m) => m.user),
    })),
  });
}

// POST: ルーム作成 {name}
export async function POST(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const meId = session.user.id;
  if (isRateLimited(`log-room:create:${meId}`, 10, 60 * 60_000)) {
    return NextResponse.json({ error: "作りすぎです" }, { status: 429 });
  }
  let body: any;
  try { body = await parseJsonBody(req); }
  catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "大きすぎます" }, { status: 413 });
    throw e;
  }
  const name = typeof body?.name === "string" ? body.name.trim().slice(0, 40) : "";
  if (!name) return NextResponse.json({ error: "ルーム名を入れてください" }, { status: 400 });
  const mine = await prisma.logRoomMember.count({ where: { userId: meId } });
  if (mine >= 50) return NextResponse.json({ error: "ルームが多すぎます" }, { status: 400 });

  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const room = await prisma.logRoom.create({
        data: {
          name, ownerId: meId, inviteCode: newInviteCode(),
          members: { create: { userId: meId } },
        },
      });
      return NextResponse.json({ room: { id: room.id, name: room.name, inviteCode: room.inviteCode } });
    } catch (e: any) {
      if (e?.code === "P2002" && attempt < 4) continue; // 招待コード衝突は引き直す
      throw e;
    }
  }
  return NextResponse.json({ error: "作成に失敗しました" }, { status: 500 });
}
