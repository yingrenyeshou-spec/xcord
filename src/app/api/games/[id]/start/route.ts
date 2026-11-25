import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { gameOrder, loadGame, pushGameStarting, pushGameState, serializeGameForViewer, applyGameStart } from "@/lib/gameApi";
import { buildGameStartPlan, normalizeGarticMode } from "@/lib/gameState";

// ゲームの開始 (REST 版)。開始はソケット (game:start) 専用だったが、
// ソケットが切れている・遅いときに開始が永久にできなくなるため、
// 参加と同じく REST でも開始できるようにする。開始トランザクションは
// ソケット側と同一 (チェーン作成 + prompt 化を 1 トランザクションに)。
// 開始後は公開 state を game / channel 両ルームへ送り、ステップタイマーも
// server.js の global 経由で登録する (未公開ならタイマー無しで進む)。
export async function POST(_req: Request, context: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const userId = (session.user as any).id as string;
  const params = await context.params;
  const game = await loadGame(params.id);
  if (!game) return NextResponse.json({ error: "not-found" }, { status: 404 });
  if (game.hostId !== userId) return NextResponse.json({ error: "not-host" }, { status: 403 });
  // INPUT #12: 開始の連打防止 (ホスト単位 10回/分)。
  if (isRateLimited(`game:start:${userId}`, 10, 60_000)) return NextResponse.json({ error: "開始回数が多すぎます" }, { status: 429 });
  if (game.status !== "lobby") return NextResponse.json({ error: "already-started" }, { status: 409 });
  const order = gameOrder(game).filter((p: any) => !p.leftAt);
  // G-12 / Solo: 開始人数はモード別。solo → 1 人以上で可、crowd → 9 人以上が必要。
  // それ以外 (normal / secret / knockoff / score / sandwich / animation / speedrun) は従来通り 2 人以上。
  const startMode = normalizeGarticMode(game.mode);
  const minPlayers = startMode === "solo" ? 1 : startMode === "crowd" ? 9 : 2;
  if (order.length < minPlayers) return NextResponse.json({ error: "need-players" }, { status: 409 });
  // ロビーのメンバーに「開始中…」を見せる (ホストの開始ボタンと同じタイミング)。
  pushGameStarting(game);
  try {
    // G-01/G-02/G-09: 開始プラン (モード別の初回 status・currentStep・締め切りと、
    // カスタムお題の step 0 事前配布) は gameState.ts の buildGameStartPlan が決める。
    // ソケット開始 (server.js) と同一。開始の二重実行は applyGameStart 内の
    // updateMany (status: "lobby") の count で防ぐ。
    const plan = buildGameStartPlan(game, order.length);
    const started = await prisma.$transaction(async (tx) => applyGameStart(tx, game.id, order, plan));
    if (!started) return NextResponse.json({ error: "already-started" }, { status: 409 });
  } catch (e) {
    console.error("[error] game start (REST) failed", e);
    // 開始中の表示を今の状態で消す (失敗してもロビーに戻る)。
    pushGameState(game);
    return NextResponse.json({ error: "failed" }, { status: 500 });
  }
  const fresh = await loadGame(game.id);
  if (!fresh) return NextResponse.json({ error: "failed" }, { status: 500 });
  pushGameState(fresh);
  try {
    (global as any)._scheduleGameStepTimer?.(fresh);
  } catch {
    // タイマー登録の失敗は開始自体を壊さない (提出で進行はする)。
  }
  return NextResponse.json({ game: serializeGameForViewer(fresh, userId) });
}
