import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { hasServerPermission } from "@/lib/permissions";
import { isRateLimited } from "@/lib/rateLimit";
import { removeStageSpeakerFromServer } from "@/lib/stage";
import { logAudit } from "@/lib/auditLog";

// Bot の削除（B-53）。トークンとサーバーメンバーシップを消す。
// Bot ユーザー行は残す（過去の投稿の表示が壊れないように）。
export async function DELETE(_: Request, context: { params: Promise<{ id: string; botId: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-12-15 連続スイープ 0141 #11: RL を認証直後へ前倒し (従来は認可DB・
  // ボディ解析の後で、連打が重処理を無制限に叩けた。失敗試行も数える)。
  // 2026-12-08 連続スイープ 0141 #11: 作成→削除→作成のループを防ぐため、
  // 削除もユーザー単位 10回/分で制限する (作成側と同じバケット流儀)。
  if (isRateLimited(`bot:delete:${session.user.id}`, 10, 60_000)) {
    return NextResponse.json({ error: "Bot の削除回数が多すぎます。少し待ってください" }, { status: 429 });
  }
  const server = await prisma.server.findUnique({ where: { id: params.id } });
  if (!server) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  if (server.ownerId !== session.user.id) {
    const member = await prisma.serverMember.findUnique({
      where: { userId_serverId: { userId: session.user.id, serverId: params.id } },
      include: { roles: { include: { role: true } } },
    });
    const roles = member?.roles.map((r) => r.role) || [];
    if (!hasServerPermission("MANAGE_CHANNELS", { isOwner: false, roles })) {
      return NextResponse.json({ error: "権限がありません" }, { status: 403 });
    }
  }
  const bot = await prisma.botToken.findUnique({ where: { id: params.botId } });
  if (!bot || bot.serverId !== params.id) {
    return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  }
  await prisma.botToken.delete({ where: { id: params.botId } });
  await prisma.serverMember.deleteMany({ where: { serverId: params.id, userId: bot.botUserId } });
  // 2026-12-13 1341 #15: Bot削除もメンバー退出と同型のため StageSpeaker
  // 行・挙手を消す (再追加で自動スピーカー復活させない)。
  await removeStageSpeakerFromServer(params.id, bot.botUserId, server.ownerId);
  await logAudit({ serverId: params.id, actorId: session.user.id, action: "bot.delete", targetType: "bot", targetId: params.botId, targetName: bot.name, details: { botUserId: bot.botUserId } });
  return NextResponse.json({ ok: true });
}
