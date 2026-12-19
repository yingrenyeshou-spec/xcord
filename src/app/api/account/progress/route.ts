// GET /api/account/progress?game=<key> → { ok, data } (無ければ data は null)
// PUT /api/account/progress { game, data } → { ok } (upsert)
// Team C のクライアントは PUT を ?game=<key> + { data } で送るため、
// game はボディ優先・無ければクエリからも受け付ける。どちらもセッション認証必須。
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import {
  err,
  isValidGameKey,
  jsonByteSize,
  MAX_DATA_BYTES,
  MAX_PROGRESS_KEYS,
  MAX_PROGRESS_TOTAL_BYTES,
  readJsonBody,
  requireUserId,
  unauth,
} from "@/lib/accountSyncServer";

export async function GET(req: Request) {
  const userId = await requireUserId();
  if (!userId) return unauth();
  // 2026-12-12 連続スイープ 2341 #11: 取得系にも 30回/分の制限。
  if (isRateLimited(`account:progress-get:${userId}`, 30, 60_000)) {
    return err(429, "進捗の取得回数が多すぎます。しばらく待ってからお試しください");
  }

  const game = new URL(req.url).searchParams.get("game");
  if (!isValidGameKey(game)) {
    return err(400, "game が不正です ([a-z0-9-_]、最大64文字)");
  }

  const row = await prisma.gameProgress.findUnique({
    where: { userId_game: { userId, game } },
  });
  return NextResponse.json({ ok: true, data: row ? row.data : null });
}

export async function PUT(req: Request) {
  const userId = await requireUserId();
  if (!userId) return unauth();

  // 2026-11-27 0941 #11: アカウント同期の書き込みにも軽いレート制限を付ける。
  // 2026-12-19: ミラー同期で bundle が増えたため 10回/分 → 60回/分
  // (ログイン直後の全 bundle push とプレイ中の変更 push が当たらないように)。
  if (isRateLimited(`account:progress:${userId}`, 60, 60_000)) {
    return err(429, "進捗の保存回数が多すぎます。しばらく待ってからお試しください");
  }

  const parsed = await readJsonBody(req);
  if (parsed.ok === false) return parsed.res; // tsconfig は strict:false のため !parsed.ok では絞り込めない (Team C 修正)
  const body = (parsed.body ?? {}) as Record<string, unknown>;

  // game はボディ優先、無ければクエリ (Team C クライアント互換)。
  const gameRaw = body.game ?? new URL(req.url).searchParams.get("game");
  if (!isValidGameKey(gameRaw)) {
    return err(400, "game が不正です ([a-z0-9-_]、最大64文字)");
  }
  const game = gameRaw;

  // 2026-12-13 連続スイープ 0741 #9: data: null も 400 にする。
  // 従来は undefined だけ弾き、null が Json 列への upsert に渡って
  // Prisma が throw し 500 になっていた (GET の「無ければ null」と
  // 混同したクライアントが送りうる)。
  if (!("data" in body) || body.data === undefined || body.data === null) {
    return err(400, "data が必要です");
  }
  if (jsonByteSize(body.data) > MAX_DATA_BYTES) {
    return err(413, "data が大きすぎます (上限 256KB)");
  }

  // 2026-12-12 連続スイープ 2341 #11: キー数・総量の上限を、ユーザー
  // 単位のアドバイザリロックで直列化した Tx 内で確認してから書く
  // (並走 PUT で上限をすり抜けないため)。総量は data::text の
  // バイト数で近似する。既存キーの更新はキー数に数えず、総量も
  // 置き換え後の値で判定する (上限超過ユーザーが縮小保存できる)。
  const newBytes = jsonByteSize(body.data);
  const result = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"account-sync:" + userId}))`;
    const rows = await tx.$queryRaw<Array<{ game: string; bytes: number }>>`
      SELECT game, octet_length(data::text) AS bytes FROM "GameProgress" WHERE "userId" = ${userId}`;
    const existing = rows.find((r) => r.game === game);
    if (!existing && rows.length >= MAX_PROGRESS_KEYS) return "keys" as const;
    const totalAfter =
      rows.reduce((sum, r) => sum + Number(r.bytes || 0), 0) -
      (existing ? Number(existing.bytes || 0) : 0) +
      newBytes;
    if (totalAfter > MAX_PROGRESS_TOTAL_BYTES) return "total" as const;
    await tx.gameProgress.upsert({
      where: { userId_game: { userId, game } },
      create: { userId, game, data: body.data as never },
      update: { data: body.data as never },
    });
    return "ok" as const;
  });
  if (result === "keys") return err(400, `進捗は ${MAX_PROGRESS_KEYS} 件までです`);
  if (result === "total") return err(413, "進捗の合計サイズが上限を超えています");
  return NextResponse.json({ ok: true });
}
