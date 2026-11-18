import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { gameOrder, loadGame, pushGameStarting, pushGameState, serializeGameForViewer } from "@/lib/gameApi";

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
  if (order.length < 2) return NextResponse.json({ error: "need-players" }, { status: 409 });
  // ロビーのメンバーに「開始中…」を見せる (ホストの開始ボタンと同じタイミング)。
  pushGameStarting(game);
  try {
    const stepEndsAt = new Date(Date.now() + game.roundLength * 1000);
    // 196V (P2-15): 開始の二重実行で stepEndsAt が書き直されないよう、
    // status 更新を条件付き (updateMany + status: "lobby") にする。
    // ソケット開始と同時にロビー判定を通過しても、片方だけが通り、
    // もう片方は already-started になる (ソケット側と同じパターン)。
    const started = await prisma.$transaction(async (tx) => {
      const updated = await tx.game.updateMany({
        where: { id: game.id, status: "lobby" },
        data: { status: "prompt", currentStep: 0, stepEndsAt },
      });
      if (updated.count === 0) return false;
      await tx.gameChain.createMany({
        data: order.map((p: any, i: number) => ({ gameId: game.id, originUserId: p.userId, position: i })),
        skipDuplicates: true,
      });
      return true;
    });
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
