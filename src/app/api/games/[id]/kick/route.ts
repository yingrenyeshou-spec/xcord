import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { cancelGameServer, loadGame, maybeAdvanceGame, pushGameState } from "@/lib/gameApi";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";

// キックの REST 版。ソケット (game:kick) が切れているときでもロビーから
// 蹴れるようにする。離脱ルートと同じ扱い: 対象の leftAt を立て、ホストが
// 蹴られた場合は参加順で次の人に交代し、誰もいなくなれば cancelled にする。
// ロビー限定 (ゲーム進行中のキックはソケット側のみ)。
export async function POST(req: Request, context: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const userId = session.user.id;
  const { id } = await context.params;
  let body: any = {};
  // 2026-12-15 連続スイープ 0141 #1: 生 req.json() を parseJsonBody に寄せる (1MB 上限・413)。
  try {
    body = (await parseJsonBody(req)) ?? {};
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  const targetId = typeof body.userId === "string" ? body.userId : "";
  const game = await loadGame(id);
  if (!game) return NextResponse.json({ error: "not-found" }, { status: 404 });
  if (game.hostId !== userId) return NextResponse.json({ error: "not-host" }, { status: 403 });
  // INPUT #12: キックの連打防止 (ホスト単位 10回/分)。
  if (isRateLimited(`game:kick:${userId}`, 10, 60_000)) return NextResponse.json({ error: "キック回数が多すぎます" }, { status: 429 });
  if (game.status !== "lobby") return NextResponse.json({ error: "not-lobby" }, { status: 409 });
  const target = (game.players ?? []).find((p: any) => p.userId === targetId);
  if (!target || target.leftAt || targetId === userId) return NextResponse.json({ error: "invalid-target" }, { status: 409 });
  await prisma.gamePlayer.update({ where: { id: target.id }, data: { leftAt: new Date(), kickedAt: new Date() } });
  // キックされた人に game:kicked を送る (ソケット側と同じ)。
  try {
    const io = (global as any)._io;
    if (io) io.to(`user:${targetId}`).emit("game:kicked", { gameId: id });
  } catch { /* 通知の失敗は致命傷ではない (次の state で弾かれる) */ }
  let fresh = await loadGame(id);
  if (!fresh) return NextResponse.json({ error: "not-found" }, { status: 404 });
  const active = (fresh.players ?? []).filter((p: any) => !p.leftAt);
  if (active.length === 0) {
    // 最後の 1 人: server.js の cancelGame 経由で中止し、タイマー・発表
    // index・観戦登録の後始末もする (2026-11-20 日次 #5)。
    await cancelGameServer(id, "all-left");
    fresh = await loadGame(id);
  } else if (target.isHost) {
    // ホスト交代: 参加順で次の在籍プレイヤーへ (離脱ルートと同じ)。
    const nextHost = [...active].sort(
      (a: any, b: any) => new Date(a.joinedAt).getTime() - new Date(b.joinedAt).getTime(),
    )[0];
    await prisma.game.update({ where: { id }, data: { hostId: nextHost.userId } });
    await prisma.gamePlayer.updateMany({ where: { gameId: id }, data: { isHost: false } });
    await prisma.gamePlayer.update({ where: { id: nextHost.id }, data: { isHost: true } });
    fresh = await loadGame(id);
  }
  if (fresh) pushGameState(fresh);
  await maybeAdvanceGame(id);
  return NextResponse.json({ ok: true, gameId: id });
}
