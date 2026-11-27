import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { ensureChannelMember, loadGame, pushGameState, serializeGameForViewer } from "@/lib/gameApi";

// ロビーへの参加。開始後の参加はできない (409)。定員に達していたら 409。
// 既に在籍中のプレイヤーが呼んだ場合は冪等に現在の状態を返す。
// ロビーで一度離脱したプレイヤーの再参加は leftAt を消して復帰させる。
export async function POST(_req: Request, context: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const userId = (session.user as any).id as string;
  if (isRateLimited(`game:join:${userId}`, 10, 10 * 60 * 1000)) {
    return NextResponse.json({ error: "参加の試行回数が多すぎます" }, { status: 429 });
  }
  const params = await context.params;
  const game = await loadGame(params.id);
  if (!game) return NextResponse.json({ error: "ゲームが見つかりません" }, { status: 404 });
  const access = await ensureChannelMember(game.channelId, userId);
  if (!access.ok) return NextResponse.json({ error: "このチャンネルへのアクセス権がありません" }, { status: 403 });
  if (game.status !== "lobby") {
    return NextResponse.json({ error: "ゲームは既に始まっています。次回から参加できます" }, { status: 409 });
  }
  const existing = game.players?.find((p: any) => p.userId === userId);
  if (existing && !existing.leftAt) {
    // 2026-11-27 日次 #7: 既に参加済みの再参加でも、切断猶予タイマーが
    // 残っていれば解除する (REST だけで戻った場合も追い出されないように)。
    try { (global as any)._cancelGameDisconnectTimer?.(game.id, userId); } catch { /* noop */ }
    return NextResponse.json({ game: serializeGameForViewer(game, userId) });
  }
  // 2026-11-20 日次スイープ #7: キックされたプレイヤーはこのゲームに
  // 再参加できない (ゲーム開始まで。kickedAt はゲームごとに持つ行のため
  // 新しいゲームには影響しない)。ソケット側 game:join も同じ判定が必要
  // (server.js 側の対応待ち。REST だけでは並行参加が通ってしまう)。
  if (existing?.kickedAt) {
    return NextResponse.json({ error: "ホストにキックされたため、このゲームには参加できません" }, { status: 403 });
  }
  const activeCount = game.players?.filter((p: any) => !p.leftAt).length ?? 0;
  if (activeCount >= game.maxPlayers) {
    return NextResponse.json({ error: "定員に達しています" }, { status: 409 });
  }
  // 並行して呼ばれても安全なよう upsert にする (ソケット参加と同時実行される)。
  // 既存なら復帰 (leftAt を消す)、無ければ新規作成。@@unique([gameId, userId])。
  await prisma.gamePlayer.upsert({
    where: { gameId_userId: { gameId: game.id, userId } },
    update: { leftAt: null },
    create: { gameId: game.id, userId },
  });
  // 2026-11-27 日次 #7: 参加 (・復帰) したら切断猶予タイマーを解除する。
  // ソケットが切れたまま REST だけで 10 秒以内に戻った場合も追い出されない。
  try { (global as any)._cancelGameDisconnectTimer?.(game.id, userId); } catch { /* noop */ }
  const fresh = await loadGame(game.id);
  if (fresh) pushGameState(fresh);
  return NextResponse.json({ game: serializeGameForViewer(fresh ?? game, userId) });
}
