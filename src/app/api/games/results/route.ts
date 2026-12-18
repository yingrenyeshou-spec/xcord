import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { isJsonBodyTooLargeError, parseJsonBody } from "@/lib/safeJson";
import { GAME_KEYS, difficultyReason, isMinesweeperDifficulty, parseDifficultyReason, type MinesweeperDifficulty } from "@/lib/gameStats";
import {
  corsPreflightResponse,
  resolveUserId,
  withCors,
} from "@/lib/tetrisStandaloneAuth";

// ミニゲームの結果をサーバーに保存する (全体ランキングの元データ)。
// result は win | loss | draw (クライアント側の "lose" は "loss" に読み替えて送ること)。
// score はソロゲームのベスト値。タイム系は「最大値 = ベスト」になるよう負の秒数で
// 送るため、整数であれば負の値も受け付ける。
// difficulty はマインスイーパーのみ (easy / normal / hard)。GameResult.reason 列に
// "difficulty:<値>" として保存し、ランキング側で難易度別に絞れるようにする
// (スキーマ変更なし。難易度なしの古い行は reason が null のまま残る)。

// 2026-12-11 日次スイープ #2/#19: "score" はベストスコアだけを運ぶ行。
// played には数えない (集計は win/loss/draw だけ)。
const RESULT_VALUES = ["win", "loss", "draw", "score"] as const;

// ゲームごとの score 絶対値の上限 (これを超える申告は不正とみなす)。
// 2048 は 4x4 盤の理論最大が約 393 万点。タイム系は秒数 (負値) なので 1 日分で十分。
const DEFAULT_MAX_SCORE_ABS = 1_000_000_000;
// PostgreSQL の bigint (Prisma BigInt) は int64 で、上限は
// 9,223,372,036,854,775,807 (約 9.22e18)。これを超える BigInt を渡すと
// Prisma が "Could not convert argument value ... to ArgumentValue" で落ちる
// (2026-12-14 本番ログ: クリッカーの 10^63 級スコアで多発)。
// double で正確に表せて int64 に収まる 9e18 を保存上限とし、クリッカーの
// 正規の巨大スコアは拒否せずここへクランプする (ランキングは上限で張り付くが、
// 保存自体は成功する。桁数まで順位付けしたくなったら Decimal 化が要る)。
const PG_BIGINT_SAFE_MAX = 9_000_000_000_000_000_000;
const MAX_SCORE_ABS: Record<string, number> = {
  clicker: PG_BIGINT_SAFE_MAX,
  game2048: 4_000_000,
  minesweeper: 86_400,
  memory: 86_400,
  solitaire: 86_400,
  snake: 10_000_000,
  mario: 100_000_000,
  mario3: 100_000_000,
  // tetris は 100_000_000 (2026-12-09 変更。旧 10_000_000 では正規の
  // マラソン記録が弾かれていた。B2B テトリス中心のゲームは 816 ライン
  // (Lv82) で 1000 万点を越え、報告者の 4,786,015 点 (Lv57 相当) の
  // ゲームから少し長いだけでも上限に達する。Lv100 純テトリス換算で
  // 約 1512 万点のため 1 億点あれば十分な余裕がある。server.js の
  // TETRIS_MAX_SCORE と同じ値にすること)。
  tetris: 100_000_000,
};

// 2026-12-15: テトリス独立サイト (別ドメイン) からの結果送信を受けるため、
// POST に限りセッション Cookie に加えて Bearer トークン認証と CORS
// (CORS_ALLOWED_ORIGINS のリスト内 Origin のみ) を追加した。
// Bearer トークンは本人のもの (login で発行・LoginSession 紐づけ) のため、
// テトリス以外の game でも Bearer で通ってしまうが、本人の記録しか
// 書けないので可とする。Cookie 経路の挙動は不変 (resolveUserId は
// Cookie を優先する)。DELETE は従来どおり Cookie 認証のみ。
const RESULTS_CORS_METHODS = "POST, OPTIONS";

export async function OPTIONS(req: Request) {
  return corsPreflightResponse(req, RESULTS_CORS_METHODS);
}

export async function POST(req: Request) {
  return withCors(await postGameResult(req), req, RESULTS_CORS_METHODS);
}

async function postGameResult(req: Request) {
  const userId = await resolveUserId(req);
  if (!userId) return NextResponse.json({ error: "未認証" }, { status: 401 });
  if (isRateLimited(`game:result:${userId}`, 30, 60 * 1000)) {
    return NextResponse.json({ error: "結果の送信回数が多すぎます。しばらく待ってからお試しください" }, { status: 429 });
  }
  let body: any;
  try {
    body = (await parseJsonBody(req)) ?? {};
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  const game = body?.game;
  const result = body?.result;
  if (typeof game !== "string" || !(GAME_KEYS as string[]).includes(game)) {
    return NextResponse.json({ error: "game が不正です" }, { status: 400 });
  }
  if (typeof result !== "string" || !(RESULT_VALUES as readonly string[]).includes(result)) {
    return NextResponse.json({ error: "result が不正です (win / loss / draw / score)" }, { status: 400 });
  }
  // 難易度別ランキング (2026-11-26): マインスイーパーのみ difficulty を受け付け、
  // GameResult.reason 列に "difficulty:<値>" として保存する (スキーマ変更なし)。
  // reason 列は fighter のペナルティ ("disconnect" / "idle" 等) でも使うが、
  // fighter の集計は game: "fighter" で絞るため衝突しない。
  // 他ゲームでの difficulty 指定は 400 (誤って reason を汚さない)。
  let difficulty: MinesweeperDifficulty | null = null;
  if (body?.difficulty !== undefined && body?.difficulty !== null) {
    if (game !== "minesweeper") {
      return NextResponse.json({ error: "difficulty はマインスイーパーでのみ指定できます" }, { status: 400 });
    }
    if (!isMinesweeperDifficulty(body.difficulty)) {
      return NextResponse.json({ error: "difficulty が不正です (easy / normal / hard)" }, { status: 400 });
    }
    difficulty = body.difficulty;
  }
  const reason: string | null = difficulty ? difficultyReason(difficulty) : null;
  // 2026-12-18: クリッカーの世界 (0=第一の世界..9=第十の世界)。クリッカー以外は 400。
  let clickerTier: number | null = null;
  if (body?.tier !== undefined && body?.tier !== null) {
    if (game !== "clicker") {
      return NextResponse.json({ error: "tier はクリッカーでのみ指定できます" }, { status: 400 });
    }
    if (typeof body.tier !== "number" || !Number.isInteger(body.tier) || body.tier < 0 || body.tier > 9) {
      return NextResponse.json({ error: "tier が不正です (0〜9)" }, { status: 400 });
    }
    clickerTier = body.tier;
  }
  // V-H2 (2026-11-19 変更、2026-12-14 上限訂正): スコアは DB の BigInt
  // (PostgreSQL int64、約 9.22e18) に収まる範囲のみ保存する。クリッカーの
  // 累計は INT_MAX も int64 も超えるため、保存時に 9e18 へクランプする。
  // 負の値はタイム系 (lowerIsBetter: 負の秒数で送る) のみ。gameStats.ts の
  // syncResultToServer が lowerIsBetter の記録だけを -Math.round(value) にする。
  const TIME_SCORE_GAMES = ["game2048", "minesweeper", "memory", "solitaire"] as const;
  let score: number | null = null;
  let scoreLog: number | null = null;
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
    // 2026-11-27 0941 #1: タイム系 (minesweeper / memory / solitaire) の
    // 正規記録は必ず負の秒数で送られる (gameStats.ts: -Math.round(value))。
    // 正のスコアを許すと 1 回 POST するだけでランキング 1 位になれるため拒否する。
    // game2048 は正のポイントが正規のため対象外。
    const POSITIVE_SCORE_FORBIDDEN_GAMES = ["minesweeper", "memory", "solitaire"] as const;
    if (body.score > 0 && (POSITIVE_SCORE_FORBIDDEN_GAMES as readonly string[]).includes(game)) {
      return NextResponse.json({ error: "score が不正です" }, { status: 400 });
    }
    // スコアはクライアント申告のため、巨大値を 1 回 POST するだけで全体ランキング 1 位に
    // なれてしまっていた。ゲームごとにあり得る上限を超える値は拒否する。
    // クリッカーだけは累計が指数的に伸びて正規でも int64 を超えるため、
    // 拒否ではなく PG_BIGINT_SAFE_MAX へクランプして保存する。
    const maxAbs = MAX_SCORE_ABS[game] ?? DEFAULT_MAX_SCORE_ABS;
    if (game === "clicker") {
      // クランプ前の生の値から対数を取る (クランプ後だと全員同じ値になる)。
      scoreLog = body.score > 1 ? Math.floor(Math.log10(body.score) * 1000) : 0;
      score = Math.min(body.score, PG_BIGINT_SAFE_MAX);
    } else if (Math.abs(body.score) > maxAbs) {
      return NextResponse.json({ error: "score が不正です" }, { status: 400 });
    } else {
      score = body.score;
    }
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
  // 2026-12-11 日次スイープ #2/#19: score 行はスコア必須・opponentId 禁止。
  // スコア無しでは bestScore に寄与せず、対戦相手付きでは勝敗行と紛れる。
  if (result === "score") {
    if (score === null) {
      return NextResponse.json({ error: "score 行には score が必要です" }, { status: 400 });
    }
    if (opponentId !== null) {
      return NextResponse.json({ error: "score 行に opponentId は指定できません" }, { status: 400 });
    }
  }
  // #17 (2026-11-20): 対戦ゲームで opponentId が付いている場合、相手が実際に
  // 同じ対戦を記録しているか確認する (相補的な結果・15 分以内・相手側の
  // opponentId が自分)。相手の記録が無ければ、存在するユーザーIDを
  // 指定しただけの水増し勝利として拒否する。
  // 現状 opponentId を送るクライアントは存在しない (FighterOnline は
  // オンライン対戦で reportGameResult を呼ばず、サーバー側の
  // fighterEndMatch が正本) ため、正規フローは壊れない。将来 opponentId を
  // 送るクライアントを増やす場合は、先に投稿した側が弾かれる点に注意し、
  // リトライかサーバー側ペアリングを入れること。
  if (opponentId) {
    // 2026-12-11 日次スイープ #4: rhythm-versus / tabletennis は対戦ゲーム
// (leaderboard / my-ranks の VERSUS_GAMES には既に入っている)。
    const VERSUS_GAMES = ["tictactoe", "connectfour", "reversi", "fighter", "rhythm-versus", "tabletennis"];
    if (!VERSUS_GAMES.includes(game)) {
      return NextResponse.json({ error: "opponentId は対戦ゲームでのみ指定できます" }, { status: 400 });
    }
    const complementary = result === "win" ? "loss" : result === "loss" ? "win" : "draw";
    const counterpart = await prisma.gameResult.findFirst({
      where: {
        userId: opponentId,
        game,
        result: complementary,
        opponentId: userId,
        createdAt: { gte: new Date(Date.now() - 15 * 60 * 1000) },
      },
      select: { id: true },
    });
    if (!counterpart) {
      return NextResponse.json({ error: "対戦相手の記録が見つかりません" }, { status: 400 });
    }
  }
  // #21 (2026-11-20): 同一内容の二重送信 (リトライ・連打・2048 のもどる後の
  // 再報告) は 10 秒以内なら新規作成せず既存行を返す。短時間に同じ
  // ゲームを 2 回遊んで同じ結果・同じスコアになる正規ケースは稀なため、
  // 誤って弾く実害はほぼ無い。
  const dup = await prisma.gameResult.findFirst({
    where: {
      userId,
      game,
      result,
      score: score === null ? null : BigInt(Math.round(score)),
      opponentId,
      // 難易度も区別する (同じ秒数で easy と hard を 10 秒以内にクリアしても別行)。
      reason,
      createdAt: { gte: new Date(Date.now() - 10 * 1000) },
    },
    select: { id: true, createdAt: true },
  });
  if (dup) {
    return NextResponse.json(
      { result: { id: dup.id, userId, game, result, score, opponentId, difficulty, createdAt: dup.createdAt }, deduped: true },
      { status: 200 },
    );
  }
  const row = await prisma.gameResult.create({
    // score は BigInt 列 (int64)。上の検証/クランプで |score| <= 9e18 に
    // 収まっているため BigInt() 変換が PostgreSQL の範囲を超えない。
    data: {
      userId, game, result,
      score: score === null ? null : BigInt(Math.round(score)),
      tier: clickerTier,
      scoreLog,
      opponentId, reason,
    },
  });
  // BigInt は JSON にできないため、レスポンスでは number に戻す。
  return NextResponse.json({
    result: { ...row, score: row.score === null ? null : Number(row.score), difficulty: parseDifficultyReason(row.reason) },
  }, { status: 201 });
}

// #22 (2026-11-20): 自分の全体ランキング用記録 (GameResult) をすべて消す。
// 戦績リセット (GamesHub) から呼ぶ。自分の行だけが対象。
export async function DELETE(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const userId = (session.user as any).id as string;
  if (isRateLimited(`game:result:delete:${userId}`, 5, 60 * 1000)) {
    return NextResponse.json({ error: "削除回数が多すぎます。しばらく待ってからお試しください" }, { status: 429 });
  }
  const deleted = await prisma.gameResult.deleteMany({ where: { userId } });
  return NextResponse.json({ deleted: deleted.count });
}
