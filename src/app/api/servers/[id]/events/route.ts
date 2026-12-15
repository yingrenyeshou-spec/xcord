import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { hasServerPermission, canViewChannel } from "@/lib/permissions";
import { isRateLimited } from "@/lib/rateLimit";
import { safeText } from "@/lib/validation";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";
import { logAudit } from "@/lib/auditLog";

const MAX_EVENTS_PER_SERVER = 50;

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
  return { server, isOwner, roles, memberId: member.id, canManage: isOwner || hasServerPermission("MANAGE_CHANNELS", { isOwner: false, roles }) };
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
      channel: { select: { id: true, name: true, isPrivate: true, allowedRoles: { select: { roleId: true, canView: true } }, allowedMembers: { select: { serverMemberId: true, canView: true } } } },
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
      // 非公開ボイスチャンネルは閲覧権限のないメンバーには名前を返さない
      // （存在自体が分かるのを防ぐ。サーバー詳細の一覧と同じ canViewChannel 判定）。
      channelName: ev.channel && canViewChannel(ev.channel, { isOwner: membership.isOwner, roles: membership.roles, serverMemberId: membership.memberId }) ? ev.channel.name : null,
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
  // 2026-12-15 連続スイープ 0141 #11: RL を認証直後へ前倒し (従来は認可DB・
  // ボディ解析の後で、連打が重処理を無制限に叩けた。失敗試行も数える)。
  // イベントは1サーバー50件まで（絵文字50件・カテゴリ50件と同水準）。
  // 作成の連打もユーザー単位1分に10回まで（ロール作成と同じ isRateLimited）。
  if (isRateLimited(`event:create:${session.user.id}`, 10, 60_000)) {
    return NextResponse.json({ error: "イベントの作成回数が多すぎます。少し待ってください" }, { status: 429 });
  }
  const membership = await getMembership(params.id, session.user.id);
  if (!membership) return NextResponse.json({ error: "サーバーのメンバーではありません" }, { status: 403 });
  if (!membership.canManage) return NextResponse.json({ error: "権限がありません" }, { status: 403 });

  // 2026-12-15 連続スイープ 0141 #1: 生 req.json() を parseJsonBody に寄せる (1MB 上限・413。
  // チャンク転送でも上限が効く)。不正 JSON・空ボディは従来通り {} 扱い。
  let body: any;
  try {
    body = (await parseJsonBody(req)) ?? {};
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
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

  // 2026-12-15 日次 #13: 上限は「未終了」イベント数で数える。従来は終了済みも
  // 数えていたため、累計50件で新規作成が永久に止まった (一覧GETは終了2時間超を
  // 隠すので画面上は空でも400)。数える範囲は一覧GETと同じ窓に揃える。
  // 件数チェック→作成の競合もサーバー単位のアドバイザリロックで直列化する。
  const cutoff = new Date(Date.now() - 2 * 60 * 60 * 1000);
  const event = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`events:${params.id}`}))`;
    const eventCount = await tx.scheduledEvent.count({
      where: {
        serverId: params.id,
        OR: [{ endsAt: { gte: cutoff } }, { endsAt: null, startsAt: { gte: cutoff } }],
      },
    });
    if (eventCount >= MAX_EVENTS_PER_SERVER) return null;
    return tx.scheduledEvent.create({
      data: { serverId: params.id, channelId, name, description: description || null, startsAt, endsAt, createdById: session.user.id },
    });
  });
  if (!event) {
    return NextResponse.json({ error: `イベントは1サーバーにつき最大${MAX_EVENTS_PER_SERVER}件までです` }, { status: 400 });
  }
  await logAudit({ serverId: params.id, actorId: session.user.id, action: "event.create", targetType: "event", targetId: event.id, targetName: event.name });
  return NextResponse.json({ ok: true, event });
}
