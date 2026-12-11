import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { hasServerPermission } from "@/lib/permissions";
import { isRateLimited } from "@/lib/rateLimit";

// 効果音の削除 (オーナー、または MANAGE_EMOJIS 権限)
export async function DELETE(_: Request, context: { params: Promise<{ id: string; soundId: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-12-11 連続スイープ 0141 #3: サウンドの削除は 10回/分まで (作成側と同じ)
  if (isRateLimited(`server-sound-delete:${session.user.id}`, 10, 60_000)) {
    return NextResponse.json({ error: "操作が多すぎます。少し待ってください" }, { status: 429 });
  }

  const server = await prisma.server.findUnique({ where: { id: params.id } });
  if (!server) return NextResponse.json({ error: "見つかりません" }, { status: 404 });

  if (server.ownerId !== session.user.id) {
    const member = await prisma.serverMember.findUnique({
      where: { userId_serverId: { userId: session.user.id, serverId: params.id } },
      include: { roles: { include: { role: true } } },
    });
    const roles = member?.roles.map((r) => r.role) || [];
    if (!hasServerPermission("MANAGE_EMOJIS", { isOwner: false, roles })) {
      return NextResponse.json({ error: "サウンドを管理する権限がありません" }, { status: 403 });
    }
  }

  const sound = await prisma.serverSound.findUnique({ where: { id: params.soundId } });
  if (!sound || sound.serverId !== params.id) {
    return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  }

  await prisma.serverSound.delete({ where: { id: params.soundId } });
  return NextResponse.json({ ok: true });
}
