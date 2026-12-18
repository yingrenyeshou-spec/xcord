import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { cancelGameServer, ensureChannelMember, loadGame, maybeAdvanceGame, pushGameState, serializeGameForViewer } from "@/lib/gameApi";

// ゲームからの離脱。進行中の離脱は server.js の game:leave と同じ扱い:
// そのプレイヤーのチェーンは残りのプレイヤーで回し続け、担当ステップはスキップされる。
// ホストが離脱した場合は参加順で次の人がホストになる。
// REST だけでの離脱でも、全員が離脱したらここで cancelled にする。
export async function POST(_req: Request, context: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const userId = (session.user as any).id as string;
  // INPUT #12: 離脱の連打防止 (10回/分)。
  if (isRateLimited(`game:leave:${userId}`, 10, 60_000)) return NextResponse.json({ error: "離脱回数が多すぎます" }, { status: 429 });
  const params = await context.params;
  const game = await loadGame(params.id);
  if (!game) return NextResponse.json({ error: "ゲームが見つかりません" }, { status: 404 });
  // チャンネルが見られない人には、終了済みゲームの発表内容（アルバム）も返さない。
  // 同じ games 配下の GET / join は両方このチェックをしており、leave だけ漏れていた。
  const access = await ensureChannelMember(game.channelId, userId);
  if (!access.ok) return NextResponse.json({ error: "このチャンネルへのアクセス権がありません" }, { status: 403 });
  const me = game.players?.find((p: any) => p.userId === userId);
  if (!me || me.leftAt) {
    return NextResponse.json({ game: serializeGameForViewer(game, userId) });
  }
  // 2026-12-18 日次 #2: leftAt 更新は Game 行ロックの中で行い、開始
  // トランザクションと直列化する (server.js の applyGameLeave と同一)。
  const left = await prisma.$transaction(async (tx) => {
    const locked = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM "Game" WHERE id = ${game.id} FOR UPDATE`;
    if (!locked || locked.length === 0) return false;
    const current = await tx.gamePlayer.findUnique({ where: { gameId_userId: { gameId: game.id, userId } } });
    if (!current || current.leftAt) return false;
    await tx.gamePlayer.update({ where: { id: current.id }, data: { leftAt: new Date() } });
    return true;
  });
  if (!left) {
    const current = await loadGame(game.id);
    return NextResponse.json({ game: serializeGameForViewer(current ?? game, userId) });
  }
  // 2026-11-27 日次 #7: 明示の離脱では切断猶予タイマーも解除する
  // (発火時の applyGameLeave は leftAt 済みで no-op になるが、掃除のため)。
  try { (global as any)._cancelGameDisconnectTimer?.(game.id, userId); } catch { /* noop */ }
  let fresh = await loadGame(game.id);
  if (!fresh) return NextResponse.json({ error: "ゲームが見つかりません" }, { status: 404 });
  const active = (fresh.players ?? []).filter((p: any) => !p.leftAt);
  // 2026-12-18 日次 #20: 終了済み (finished) / 中止済み (cancelled) は
  // 全員 leave しても cancelled に戻さない (cancelGameServer 側でも弾く)。
  if (active.length === 0 && fresh.status !== "finished" && fresh.status !== "cancelled") {
    // 最後の 1 人: server.js の cancelGame 経由で中止し、タイマー・発表
    // index・観戦登録の後始末もする (2026-11-20 日次 #5)。
    await cancelGameServer(game.id, "all-left");
    fresh = await loadGame(game.id);
  } else if (active.length > 0 && me.isHost) {
    // ホスト交代: 参加順で次の在籍プレイヤーへ。
    const nextHost = [...active].sort(
      (a: any, b: any) => new Date(a.joinedAt).getTime() - new Date(b.joinedAt).getTime(),
    )[0];
    await prisma.game.update({ where: { id: game.id }, data: { hostId: nextHost.userId } });
    await prisma.gamePlayer.updateMany({ where: { gameId: game.id }, data: { isHost: false } });
    await prisma.gamePlayer.update({ where: { id: nextHost.id }, data: { isHost: true } });
    fresh = await loadGame(game.id);
  }
  if (fresh) pushGameState(fresh);
  // D-7: REST 経由の離脱でも、残り全員が提出済みなら即座に次へ進める。
  // 従来は次の提出かステップのタイマーまで進行が止まっていた。
  await maybeAdvanceGame(game.id);
  return NextResponse.json({ game: serializeGameForViewer(fresh ?? game, userId) });
}
