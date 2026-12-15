import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";

// POST /api/servers/[id]/events/[eventId]/rsvp  body: { status: "going" | "interested" }
// DELETE 同じパス → 参加表明を取り消す
export async function POST(req: Request, context: { params: Promise<{ id: string; eventId: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-12-11 連続スイープ 0141 #3: RSVP の表明は 30回/分まで (POST/DELETE で同一バケット。反転の連打を防ぐ)
  if (isRateLimited(`event-rsvp:${session.user.id}`, 30, 60_000)) {
    return NextResponse.json({ error: "操作が多すぎます。少し待ってください" }, { status: 429 });
  }
  // 2026-12-15 連続スイープ 0141 #1: 生 req.json() を parseJsonBody に寄せる (1MB 上限・413。
  // チャンク転送でも上限が効く)。不正 JSON・空ボディは従来通り {} 扱い。
  let body: any;
  try {
    body = (await parseJsonBody(req)) ?? {};
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  if (body.status !== "going" && body.status !== "interested") {
    return NextResponse.json({ error: "指定が不正です" }, { status: 400 });
  }
  const event = await prisma.scheduledEvent.findUnique({ where: { id: params.eventId } });
  if (!event || event.serverId !== params.id) return NextResponse.json({ error: "イベントが見つかりません" }, { status: 404 });
  const member = await prisma.serverMember.findUnique({ where: { userId_serverId: { userId: session.user.id, serverId: params.id } } });
  if (!member) return NextResponse.json({ error: "サーバーのメンバーではありません" }, { status: 403 });

  await prisma.eventRsvp.upsert({
    where: { eventId_userId: { eventId: params.eventId, userId: session.user.id } },
    create: { eventId: params.eventId, userId: session.user.id, status: body.status },
    update: { status: body.status },
  });
  return NextResponse.json({ ok: true });
}

export async function DELETE(_req: Request, context: { params: Promise<{ id: string; eventId: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-12-11 連続スイープ 0141 #3: RSVP の取消は 30回/分まで (POST と同一バケット)
  if (isRateLimited(`event-rsvp:${session.user.id}`, 30, 60_000)) {
    return NextResponse.json({ error: "操作が多すぎます。少し待ってください" }, { status: 429 });
  }
  await prisma.eventRsvp.deleteMany({ where: { eventId: params.eventId, userId: session.user.id } });
  return NextResponse.json({ ok: true });
}
