import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { canViewChannel, hasServerPermission } from "@/lib/permissions";
import { pushServerEvent } from "@/lib/realtimeNotify";
import { logAudit } from "@/lib/auditLog";
import { isRateLimited } from "@/lib/rateLimit";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";

// スレッドのアーカイブ／復活（B-49）。スレッド作成者、オーナー、
// MANAGE_CHANNELS 権限のメンバーのみ。
export async function POST(req: Request, context: { params: Promise<{ id: string; channelId: string; threadId: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-12-15 連続スイープ 0141 #11: RL を認証直後へ前倒し (従来は認可DB・
  // ボディ解析の後で、連打が重処理を無制限に叩けた。失敗試行も数える)。
  // 2026-12-08 日次 #17: アーカイブ／復活の連打を抑える（作成と同じくレート制限）。
  if (isRateLimited(`thread-archive:${session.user.id}`, 10, 60_000)) {
    return NextResponse.json({ error: "アーカイブの切り替え間隔が短すぎます" }, { status: 429 });
  }
  const server = await prisma.server.findUnique({ where: { id: params.id } });
  if (!server) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  const thread = await prisma.channel.findUnique({ where: { id: params.threadId } });
  if (!thread || thread.serverId !== params.id || thread.threadOfId !== params.channelId) {
    return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  }
  const isOwner = server.ownerId === session.user.id;
  const member = await prisma.serverMember.findUnique({
    where: { userId_serverId: { userId: session.user.id, serverId: params.id } },
    include: { roles: { include: { role: true } } },
  });
  if (!member) return NextResponse.json({ error: "このサーバーのメンバーではありません" }, { status: 403 });
  const myRoles = member.roles.map((r) => r.role);
  const canManage = isOwner || hasServerPermission("MANAGE_CHANNELS", { isOwner: false, roles: myRoles });
  if (thread.createdById !== session.user.id && !canManage) {
    return NextResponse.json({ error: "権限がありません" }, { status: 403 });
  }
  // 2026-12-15 日次スイープ低優先: 親チャンネル (無ければスレッド自体)
  // の閲覧権を必須化する。従来は閲覧権を失ったスレッド作成者が
  // アーカイブ／復活を繰り返せた。スレッドの許可リストは作成時の
  // コピーのため、現在の親の権限で判定する。
  const parentChannel = await prisma.channel.findUnique({
    where: { id: params.channelId },
    select: { isPrivate: true, allowedRoles: true, allowedMembers: true },
  });
  const viewTarget =
    parentChannel ??
    (await prisma.channel.findUnique({
      where: { id: params.threadId },
      select: { isPrivate: true, allowedRoles: true, allowedMembers: true },
    }));
  if (
    !viewTarget ||
    !canViewChannel(viewTarget, { isOwner, roles: myRoles, serverMemberId: member.id })
  ) {
    return NextResponse.json({ error: "アクセス権がありません" }, { status: 403 });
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
  const archived = body.archived === true;
  const updated = await prisma.channel.update({
    where: { id: params.threadId },
    data: { archivedAt: archived ? new Date() : null },
  });
  // 2026-12-08 日次 #17: 他クライアントへ配信し、監査ログにも残す
  // （従来は DB 更新だけで、他クライアントの一覧は古いままだった）。
  pushServerEvent(params.id, "server:channel-update", {
    action: "updated",
    channel: { id: updated.id, archivedAt: updated.archivedAt, threadOfId: params.channelId },
  });
  await logAudit({
    serverId: params.id,
    actorId: session.user.id,
    action: archived ? "thread.archive" : "thread.unarchive",
    targetType: "channel",
    targetId: updated.id,
    targetName: thread.name,
  });
  return NextResponse.json({ id: updated.id, archivedAt: updated.archivedAt });
}
