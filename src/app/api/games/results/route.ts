import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { GAME_KEYS } from "@/lib/gameStats";

// ミニゲームの結果をサーバーに保存する (全体ランキングの元データ)。
// result は win | loss | draw (クライアント側の "lose" は "loss" に読み替えて送ること)。
// score はソロゲームのベスト値。タイム系は「最大値 = ベスト」になるよう負の秒数で
// 送るため、整数であれば負の値も受け付ける。

const RESULT_VALUES = ["win", "loss", "draw"] as const;

export async function POST(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const userId = (session.user as any).id as string;
  if (isRateLimited(`game:result:${userId}`, 30, 60 * 1000)) {
    return NextResponse.json({ error: "結果の送信回数が多すぎます。しばらく待ってからお試しください" }, { status: 429 });
  }
  const body = await req.json().catch(() => ({}));
  const game = body?.game;
  const result = body?.result;
  if (typeof game !== "string" || !(GAME_KEYS as string[]).includes(game)) {
    return NextResponse.json({ error: "game が不正です" }, { status: 400 });
  }
  if (typeof result !== "string" || !(RESULT_VALUES as readonly string[]).includes(result)) {
    return NextResponse.json({ error: "result が不正です (win / loss / draw)" }, { status: 400 });
  }
  // V-H2 (2026-11-19 変更): スコアは DB の BigInt に収まる範囲のみ受け付ける。
  // クリッカーの累計は INT_MAX (2,147,483,647) をすぐに超えるため、Int32 の
  // 範囲チェックではランキングが上限に張り付いていた。1e300 までの整数を受け付け、
  // BigInt に変換して保存する (double の精度で十分な順位付けができる)。
  // 負の値はタイム系 (lowerIsBetter: 負の秒数で送る) のみ。gameStats.ts の
  // syncResultToServer が lowerIsBetter の記録だけを -Math.round(value) にする。
  const TIME_SCORE_GAMES = ["game2048", "minesweeper", "memory"] as const;
  let score: number | null = null;
  if (body?.score !== undefined && body?.score !== null) {
    if (typeof body.score !== "number" || !Number.isInteger(body.score)) {
      return NextResponse.json({ error: "score は整数で指定してください" }, { status: 400 });
    }
    if (!Number.isFinite(body.score) || Math.abs(body.score) > 1e300) {
      return NextResponse.json({ error: "score が不正です" }, { status: 400 });
    }
    if (body.score < 0 && !(TIME_SCORE_GAMES as readonly string[]).includes(game)) {
      return NextResponse.json({ error: "score が不正です" }, { status: 400 });
    }
    score = body.score;
  }
  let opponentId: string | null = null;
  if (body?.opponentId !== undefined && body?.opponentId !== null) {
    if (typeof body.opponentId !== "string" || !body.opponentId) {
      return NextResponse.json({ error: "opponentId が不正です" }, { status: 400 });
    }
    if (body.opponentId === userId) {
      return NextResponse.json({ error: "opponentId が不正です" }, { status: 400 });
    }
    const opponent = await prisma.user.findUnique({ where: { id: body.opponentId }, select: { id: true } });
    if (!opponent) {
      return NextResponse.json({ error: "opponentId が不正です" }, { status: 400 });
    }
    opponentId = body.opponentId;
  }
  const row = await prisma.gameResult.create({
    // score は BigInt 列。JSON の number (double) から変換する。
    // 整数値の double なら BigInt() に渡せる (1e60 でも可)。
    data: { userId, game, result, score: score === null ? null : BigInt(Math.round(score)), opponentId },
  });
  // BigInt は JSON にできないため、レスポンスでは number に戻す。
  return NextResponse.json({ result: { ...row, score: row.score === null ? null : Number(row.score) } }, { status: 201 });
}
