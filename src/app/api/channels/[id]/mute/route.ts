import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { canViewChannel } from "@/lib/permissions";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";
import { isRateLimited } from "@/lib/rateLimit";

const LEVELS = new Set(["all", "mentions", "none"]);

// POST /api/channels/[id]/mute  body: { notifyLevel?: "all"|"mentions"|"none", muted?: boolean }
export async function POST(req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const me = session.user.id;
  // 2026-12-11 連続スイープ 0141 #7: チャンネルのミュート変更は 30回/分まで
  if (isRateLimited(`channel-mute:${me}`, 30, 60_000)) {
    return NextResponse.json({ error: "操作が多すぎます。少し待ってください" }, { status: 429 });
  }
  const channel = await prisma.channel.findUnique({
    where: { id: params.id },
    select: { id: true, serverId: true, isPrivate: true, allowedRoles: true, allowedMembers: true, server: { select: { ownerId: true } } },
  });
  if (!channel) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  const member = await prisma.serverMember.findUnique({
    where: { userId_serverId: { userId: me, serverId: channel.serverId } },
    include: { roles: { include: { role: true } } },
  });
  if (!member) return NextResponse.json({ error: "このサーバーのメンバーではありません" }, { status: 403 });
  const canView = canViewChannel(channel, { isOwner: channel.server.ownerId === me, roles: member.roles.map((r) => r.role), serverMemberId: member.id });
  if (!canView) return NextResponse.json({ error: "このチャンネルへのアクセス権がありません" }, { status: 403 });
  // 2026-12-08 日次 #26: 巨大ボディをそのまま読まない（1MB 上限・413）。
  let rawBody: unknown = null;
  try {
    rawBody = await parseJsonBody(req);
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  const body = (rawBody && typeof rawBody === "object" && !Array.isArray(rawBody) ? rawBody : {}) as Record<string, unknown>;
  const data: any = {};
  if (typeof body.notifyLevel === "string" && LEVELS.has(body.notifyLevel)) data.notifyLevel = body.notifyLevel;
  if (typeof body.muted === "boolean") data.muted = body.muted;
  // 「通知しない」はミュートと同じ扱いにする（集計で使う）。
  if (data.notifyLevel === "none") data.muted = true;
  if (data.notifyLevel && data.notifyLevel !== "none" && data.muted === undefined) data.muted = false;
  if (Object.keys(data).length === 0) return NextResponse.json({ error: "指定が不正です" }, { status: 400 });
  const updated = await prisma.channelReadState.upsert({
    where: { userId_channelId: { userId: me, channelId: params.id } },
    update: data,
    // 2026-12-08 日次 #7: 初回ミュートで lastReadAt を現在時刻にすると、
    // ミュート中の新着が解除後に既読扱いになる。行が無い＝未読のため、未読位置は
    // エポックにし、ミュート操作では lastReadAt を一切更新しない。
    create: { userId: me, channelId: params.id, lastReadAt: new Date(0), muted: data.muted ?? false, notifyLevel: data.notifyLevel ?? null },
    select: { muted: true, notifyLevel: true },
  });
  return NextResponse.json({ channelId: params.id, ...updated });
}
