import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

// POST /api/servers/[id]/events/[eventId]/rsvp  body: { status: "going" | "interested" }
// DELETE 同じパス → 参加表明を取り消す
export async function POST(req: Request, context: { params: Promise<{ id: string; eventId: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const body = await req.json().catch(() => ({}));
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
  await prisma.eventRsvp.deleteMany({ where: { eventId: params.eventId, userId: session.user.id } });
  return NextResponse.json({ ok: true });
}
