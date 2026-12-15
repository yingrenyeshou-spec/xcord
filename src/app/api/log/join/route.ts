import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";
import { LOG_ROOM_MAX_MEMBERS } from "@/lib/dayLog";

// POST: 招待コードで参加 {code}
export async function POST(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const meId = session.user.id;
  // コード総当たり防止
  if (isRateLimited(`log-room:join:${meId}`, 20, 10 * 60_000)) {
    return NextResponse.json({ error: "試行が多すぎます" }, { status: 429 });
  }
  let body: any;
  try { body = await parseJsonBody(req); }
  catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "大きすぎます" }, { status: 413 });
    throw e;
  }
  // 長さ検査を正規化より前に (巨大文字列の trim/upper コピーを避ける)。
  const code =
    typeof body?.code === "string" && body.code.length <= 64
      ? body.code.trim().toUpperCase().slice(0, 16)
      : "";
  if (!code) return NextResponse.json({ error: "コードを入れてください" }, { status: 400 });
  const room = await prisma.logRoom.findUnique({
    where: { inviteCode: code },
    include: { _count: { select: { members: true } } },
  });
  if (!room) return NextResponse.json({ error: "ルームが見つかりません" }, { status: 404 });

  // ブロック関係がある相手のルームには入れない (強制同席防止)
  const memberIds = (await prisma.logRoomMember.findMany({ where: { roomId: room.id }, select: { userId: true } })).map((m) => m.userId);
  if (memberIds.includes(meId)) return NextResponse.json({ room: { id: room.id, name: room.name } });
  const blocked = await prisma.block.findFirst({
    where: {
      OR: [
        { blockerId: meId, blockedId: { in: memberIds } },
        { blockedId: meId, blockerId: { in: memberIds } },
      ],
    },
    select: { id: true },
  });
  if (blocked) return NextResponse.json({ error: "参加できません" }, { status: 403 });
  if (room._count.members >= LOG_ROOM_MAX_MEMBERS) {
    return NextResponse.json({ error: `満員です (${LOG_ROOM_MAX_MEMBERS}人まで)` }, { status: 400 });
  }
  // 2026-12-15 連続スイープ 0941 A #4-5: 人数チェック→作成が非原子で、
  // 同時参加で上限 (20人) を超えられた。ルーム単位ロックの Tx 内で
  // 数え直してから作成する (招待参加・予約投稿と同じ方式)。
  const joined = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"log-room-join:" + room.id}))`;
    const existing = await tx.logRoomMember.findUnique({
      where: { roomId_userId: { roomId: room.id, userId: meId } },
      select: { id: true },
    });
    if (existing) return true;
    const count = await tx.logRoomMember.count({ where: { roomId: room.id } });
    if (count >= LOG_ROOM_MAX_MEMBERS) return false;
    await tx.logRoomMember.create({ data: { roomId: room.id, userId: meId } });
    return true;
  });
  if (!joined) {
    return NextResponse.json({ error: `満員です (${LOG_ROOM_MAX_MEMBERS}人まで)` }, { status: 400 });
  }
  return NextResponse.json({ room: { id: room.id, name: room.name } });
}
