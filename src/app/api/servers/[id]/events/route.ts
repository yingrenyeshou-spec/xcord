import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { hasServerPermission } from "@/lib/permissions";
import { safeText } from "@/lib/validation";

async function getMembership(serverId: string, userId: string) {
  const server = await prisma.server.findUnique({ where: { id: serverId } });
  if (!server) return null;
  const member = await prisma.serverMember.findUnique({
    where: { userId_serverId: { userId, serverId } },
    include: { roles: { include: { role: true } } },
  });
  if (!member) return null;
  const isOwner = server.ownerId === userId;
  const roles = member.roles.map((r) => r.role);
  return { server, isOwner, roles, canManage: isOwner || hasServerPermission("MANAGE_CHANNELS", { isOwner: false, roles }) };
}

// GET /api/servers/[id]/events → 開催中・今後のイベント一覧
export async function GET(_req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const membership = await getMembership(params.id, session.user.id);
  if (!membership) return NextResponse.json({ error: "サーバーのメンバーではありません" }, { status: 403 });

  // 終了から2時間以内のものも残す（「さっき終わったイベント」を見返せるように）。
  const cutoff = new Date(Date.now() - 2 * 60 * 60 * 1000);
  const events = await prisma.scheduledEvent.findMany({
    where: { serverId: params.id, OR: [{ endsAt: { gte: cutoff } }, { endsAt: null, startsAt: { gte: cutoff } }] },
    orderBy: { startsAt: "asc" },
    include: {
      createdBy: { select: { id: true, username: true, displayName: true } },
      channel: { select: { id: true, name: true } },
      rsvps: { select: { userId: true, status: true } },
    },
  });

  return NextResponse.json({
    events: events.map((ev) => ({
      id: ev.id,
      name: ev.name,
      description: ev.description,
      startsAt: ev.startsAt,
      endsAt: ev.endsAt,
      channelId: ev.channelId,
      channelName: ev.channel?.name || null,
      createdBy: ev.createdBy,
      createdAt: ev.createdAt,
      counts: {
        going: ev.rsvps.filter((r) => r.status === "going").length,
        interested: ev.rsvps.filter((r) => r.status === "interested").length,
      },
      myStatus: ev.rsvps.find((r) => r.userId === session.user.id)?.status || null,
      canDelete: ev.createdById === session.user.id || membership.canManage,
    })),
  });
}

// POST /api/servers/[id]/events  body: { name, description?, startsAt, endsAt?, channelId? }
export async function POST(req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const membership = await getMembership(params.id, session.user.id);
  if (!membership) return NextResponse.json({ error: "サーバーのメンバーではありません" }, { status: 403 });
  if (!membership.canManage) return NextResponse.json({ error: "権限がありません" }, { status: 403 });

  const body = await req.json().catch(() => ({}));
  const name = typeof body.name === "string" ? body.name.trim().slice(0, 100) : "";
  const description = typeof body.description === "string" ? body.description.trim().slice(0, 500) : null;
  if (name && !safeText(100).safeParse(name).success) {
    return NextResponse.json({ error: "イベント名に制御文字は使用できません" }, { status: 400 });
  }
  if (description && !safeText(500).safeParse(description).success) {
    return NextResponse.json({ error: "イベントの説明に制御文字は使用できません" }, { status: 400 });
  }
  const startsAt = new Date(body.startsAt);
  const endsAt = body.endsAt ? new Date(body.endsAt) : null;
  if (!name) return NextResponse.json({ error: "イベント名を入力してください" }, { status: 400 });
  if (Number.isNaN(startsAt.getTime())) return NextResponse.json({ error: "開始日時が不正です" }, { status: 400 });
  if (startsAt.getTime() <= Date.now()) return NextResponse.json({ error: "開始日時は現在より後にしてください" }, { status: 400 });
  if (endsAt && (Number.isNaN(endsAt.getTime()) || endsAt.getTime() <= startsAt.getTime())) {
    return NextResponse.json({ error: "終了日時は開始日時より後にしてください" }, { status: 400 });
  }
  let channelId: string | null = null;
  if (typeof body.channelId === "string" && body.channelId) {
    const channel = await prisma.channel.findUnique({ where: { id: body.channelId } });
    if (!channel || channel.serverId !== params.id || channel.type !== "voice") {
      return NextResponse.json({ error: "指定されたボイスチャンネルがありません" }, { status: 400 });
    }
    channelId = channel.id;
  }

  const event = await prisma.scheduledEvent.create({
    data: { serverId: params.id, channelId, name, description: description || null, startsAt, endsAt, createdById: session.user.id },
  });
  return NextResponse.json({ ok: true, event });
}
