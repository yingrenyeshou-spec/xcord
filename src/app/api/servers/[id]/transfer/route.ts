import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { logAudit } from "@/lib/auditLog";
import { pushServerEvent, pushUserEvent, recheckServerVoiceAccess } from "@/lib/realtimeNotify";
import { broadcastAllStageSpeakers } from "@/lib/stage";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";
import { isRateLimited } from "@/lib/rateLimit";

// オーナー譲渡 (オーナーのみ実行可)。譲渡先はそのサーバーのメンバーであること。
// 譲渡時に server.ownerId を譲渡先に変更し、旧オーナーの membership の role を member に落とす。
export async function POST(req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-12-11 連続スイープ 0141 #2: オーナー譲渡は 5回/時まで (譲渡の往復による監査ログ・fan-out 増殖を防ぐ)
  if (isRateLimited(`server-transfer:${session.user.id}`, 5, 60 * 60_000)) {
    return NextResponse.json({ error: "操作が多すぎます。少し待ってください" }, { status: 429 });
  }

  const server = await prisma.server.findUnique({ where: { id: params.id } });
  if (!server) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  if (server.ownerId !== session.user.id) {
    return NextResponse.json({ error: "オーナーの譲渡ができるのはサーバーを作成した本人のみです" }, { status: 403 });
  }

  let body: any;
  try {
    body = await parseJsonBody(req);
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  if (!body) return NextResponse.json({ error: "リクエストの形式が不正です" }, { status: 400 });
  // userId を主とし、memberId (ServerMember.id) も受け付ける。
  const memberId = String(body.memberId || "");
  const userIdInput = String(body.userId || "");
  if (!memberId && !userIdInput) return NextResponse.json({ error: "userIdまたはmemberIdが必要です" }, { status: 400 });

  const target = memberId
    ? await prisma.serverMember.findUnique({ where: { id: memberId }, include: { user: { select: { username: true } } } })
    : await prisma.serverMember.findUnique({
        where: { userId_serverId: { userId: userIdInput, serverId: params.id } },
        include: { user: { select: { username: true } } },
      });
  if (!target || target.serverId !== params.id) {
    return NextResponse.json({ error: "譲渡先がこのサーバーのメンバーではありません" }, { status: 404 });
  }
  if (target.userId === session.user.id) {
    return NextResponse.json({ error: "自分自身には譲渡できません" }, { status: 400 });
  }

  await prisma.$transaction([
    prisma.server.update({ where: { id: params.id }, data: { ownerId: target.userId } }),
    // 旧オーナーの membership の role を member に落とす。
    prisma.serverMember.updateMany({
      where: { userId: session.user.id, serverId: params.id },
      data: { role: "member" },
    }),
    // 新オーナーの membership の role を owner にする。
    prisma.serverMember.updateMany({
      where: { userId: target.userId, serverId: params.id },
      data: { role: "owner" },
    }),
  ]);

  pushServerEvent(params.id, "server:update", { serverId: params.id, ownerId: target.userId });
  // 2026-12-13 1341 #6: 譲渡で旧オーナーが非公開ステージの閲覧権・
  // 発言権を失っても追い出されず話し続けられた。再確認スイープと
  // 全ステージへのスピーカー再配信を行う。
  recheckServerVoiceAccess(params.id);
  void broadcastAllStageSpeakers(params.id);
  pushUserEvent(session.user.id, "server:list-changed", { action: "updated", serverId: params.id });
  pushUserEvent(target.userId, "server:list-changed", { action: "updated", serverId: params.id });

  // 監査ログ: 譲渡専用のアクションが無いため server.update として記録する。
  await logAudit({
    serverId: params.id,
    actorId: session.user.id,
    action: "server.update",
    targetType: "user",
    targetId: target.userId,
    targetName: target.user ? `@${target.user.username}` : null,
    details: { transferredTo: target.userId },
  });

  return NextResponse.json({ ok: true, ownerId: target.userId });
}
