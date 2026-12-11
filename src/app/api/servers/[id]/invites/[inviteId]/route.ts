// F6: 期限付き・回数制限付き招待コードの失効 (削除)。オーナーのみ。
import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { logAudit } from "@/lib/auditLog";
import { isRateLimited } from "@/lib/rateLimit";

export async function DELETE(_: Request, context: { params: Promise<{ id: string; inviteId: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-12-11 連続スイープ 0141 #3: 招待の削除は 30回/分まで (招待作成と同じ)
  if (isRateLimited(`server-invite-delete:${session.user.id}`, 30, 60_000)) {
    return NextResponse.json({ error: "操作が多すぎます。少し待ってください" }, { status: 429 });
  }

  const invite = await prisma.serverInvite.findUnique({
    where: { id: params.inviteId },
    select: { id: true, serverId: true, code: true, server: { select: { ownerId: true } } },
  });
  if (!invite || invite.serverId !== params.id) {
    return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  }
  if (invite.server.ownerId !== session.user.id) {
    return NextResponse.json({ error: "権限がありません" }, { status: 403 });
  }

  await prisma.serverInvite.delete({ where: { id: params.inviteId } });
  await logAudit({ serverId: params.id, actorId: session.user.id, action: "invite.delete", targetType: "invite", targetId: params.inviteId, targetName: invite.code });
  return NextResponse.json({ ok: true });
}
