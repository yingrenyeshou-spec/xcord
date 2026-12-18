import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { ensureChannelMember, loadGame, pushGameState, serializeGameForViewer } from "@/lib/gameApi";
import { normalizeGarticMode } from "@/lib/gameState";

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
  // 2026-12-18 日次 #7: 判定→upsert を Game 行ロックのトランザクションで
  // 直列化し、status / 定員 / キック済みをロックの中で再確認する。
  // 開始・他参加と競合しても開始後参加・定員超過にならない (ソケット側と同一)。
  const joined = await prisma.$transaction(async (tx) => {
    const locked = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM "Game" WHERE id = ${game.id} FOR UPDATE`;
    if (!locked || locked.length === 0) return { ok: false as const, error: "not-found" };
    const current = await tx.game.findUnique({ where: { id: game.id }, include: { players: true } });
    if (!current) return { ok: false as const, error: "not-found" };
    if (current.status !== "lobby") return { ok: false as const, error: "already-started" };
    const existing = current.players.find((p) => p.userId === userId);
    // 2026-11-20 日次スイープ #7: キックされたプレイヤーはこのゲームに
    // 再参加できない (ゲーム開始まで。kickedAt はゲームごとに持つ行のため
    // 新しいゲームには影響しない)。
    if (existing?.kickedAt) return { ok: false as const, error: "kicked" };
    if (existing && !existing.leftAt) return { ok: true as const, already: true };
    const activeCount = current.players.filter((p) => !p.leftAt).length;
    // 2026-12-18 日次 #17: Solo は作成前からあるゲームでも上限 1。
    const cap = normalizeGarticMode(current.mode) === "solo" ? 1 : current.maxPlayers;
    if (activeCount >= cap) return { ok: false as const, error: "full" };
    // 既存なら復帰 (leftAt を消す)、無ければ新規作成。@@unique([gameId, userId])。
    await tx.gamePlayer.upsert({
      where: { gameId_userId: { gameId: game.id, userId } },
      update: { leftAt: null },
      create: { gameId: game.id, userId },
    });
    return { ok: true as const, already: false };
  });
  if (!joined.ok) {
    if (joined.error === "not-found") return NextResponse.json({ error: "ゲームが見つかりません" }, { status: 404 });
    if (joined.error === "kicked") {
      return NextResponse.json({ error: "ホストにキックされたため、このゲームには参加できません" }, { status: 403 });
    }
    if (joined.error === "full") return NextResponse.json({ error: "定員に達しています" }, { status: 409 });
    return NextResponse.json({ error: "ゲームは既に始まっています。次回から参加できます" }, { status: 409 });
  }
  if (joined.already) {
    // 2026-11-27 日次 #7: 既に参加済みの再参加でも、切断猶予タイマーが
    // 残っていれば解除する (REST だけで戻った場合も追い出されないように)。
    try { (global as any)._cancelGameDisconnectTimer?.(game.id, userId); } catch { /* noop */ }
    const current = await loadGame(game.id);
    return NextResponse.json({ game: serializeGameForViewer(current ?? game, userId) });
  }
  // 2026-11-27 日次 #7: 参加 (・復帰) したら切断猶予タイマーを解除する。
  // ソケットが切れたまま REST だけで 10 秒以内に戻った場合も追い出されない。
  try { (global as any)._cancelGameDisconnectTimer?.(game.id, userId); } catch { /* noop */ }
  const fresh = await loadGame(game.id);
  if (fresh) pushGameState(fresh);
  return NextResponse.json({ game: serializeGameForViewer(fresh ?? game, userId) });
}
