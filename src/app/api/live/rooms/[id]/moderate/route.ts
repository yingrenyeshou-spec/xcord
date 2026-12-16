import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { liveKitRoomService } from "@/lib/liveKitServer";
import { isRateLimited } from "@/lib/rateLimit";

type Ctx = { params: Promise<{ id: string }> };

async function hostStream(context: Ctx) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return { error: NextResponse.json({ error: "未認証" }, { status: 401 }) };
  const { id } = await context.params;
  const stream = await prisma.liveStream.findUnique({ where: { id } });
  if (!stream) return { error: NextResponse.json({ error: "配信が見つかりません" }, { status: 404 }) };
  if (stream.creatorId !== session.user.id) return { error: NextResponse.json({ error: "配信者のみ操作できます" }, { status: 403 }) };
  if (isRateLimited(`live-moderate:${session.user.id}`, 30, 60_000)) return { error: NextResponse.json({ error: "操作が速すぎます。少し待ってください" }, { status: 429 }) };
  return { stream };
}

/** 停止中・BAN中のユーザー一覧。 */
export async function GET(_req: Request, context: Ctx) {
  const { stream, error } = await hostStream(context);
  if (!stream) return error;
  const rows = await prisma.liveStreamBan.findMany({
    where: { creatorId: stream.creatorId, OR: [{ until: null }, { until: { gt: new Date() } }] },
    orderBy: { createdAt: "desc" }, take: 100,
  });
  const users = await prisma.user.findMany({
    where: { id: { in: rows.map((r) => r.userId) } },
    select: { id: true, username: true, displayName: true },
  });
  const byId = new Map(users.map((u) => [u.id, u]));
  return NextResponse.json({ items: rows.map((r) => ({ userId: r.userId, until: r.until, user: byId.get(r.userId) ?? null })) });
}

export async function POST(req: Request, context: Ctx) {
  const { stream, error } = await hostStream(context);
  if (!stream) return error;
  const body = await req.json().catch(() => null);
  const userId = typeof body?.userId === "string" ? body.userId : "";
  const action = body?.action;
  if (!userId || userId === stream.creatorId || !["timeout", "ban", "unban"].includes(action)) {
    return NextResponse.json({ error: "入力が不正です" }, { status: 400 });
  }
  const creatorId = stream.creatorId;
  if (action === "unban") {
    await prisma.liveStreamBan.deleteMany({ where: { creatorId, userId } });
    return NextResponse.json({ ok: true });
  }
  if (!(await prisma.user.findUnique({ where: { id: userId }, select: { id: true } }))) {
    return NextResponse.json({ error: "ユーザーが見つかりません" }, { status: 404 });
  }
  const minutes = Math.min(1440, Math.max(1, Math.floor(Number(body.minutes) || 10)));
  const until = action === "ban" ? null : new Date(Date.now() + minutes * 60_000);
  // BAN 済みの相手を一時停止で弱めない。
  const current = await prisma.liveStreamBan.findUnique({ where: { creatorId_userId: { creatorId, userId } } });
  if (current && current.until === null && action === "timeout") return NextResponse.json({ error: "すでにBANしています" }, { status: 409 });
  await prisma.liveStreamBan.upsert({
    where: { creatorId_userId: { creatorId, userId } },
    create: { creatorId, userId, until }, update: { until },
  });
  if (action === "ban") {
    const service = liveKitRoomService();
    if (service) {
      const liveRooms = await prisma.liveStream.findMany({
        where: { creatorId, status: { in: ["starting", "live"] } }, select: { roomName: true },
      }).catch(() => []);
      const rooms = [...new Set([stream.roomName, ...liveRooms.map((r) => r.roomName)])];
      await Promise.all(rooms.map((room) => service.removeParticipant(room, userId).catch(() => undefined)));
    }
  }
  return NextResponse.json({ ok: true, until });
}
