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
  readJsonBody,
  requireUserId,
  unauth,
} from "@/lib/accountSyncServer";

export async function GET(req: Request) {
  const userId = await requireUserId();
  if (!userId) return unauth();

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

  // 2026-11-27 0941 #11: アカウント同期の書き込みにも軽いレート制限を付ける (10回/分)。
  if (isRateLimited(`account:progress:${userId}`, 10, 60_000)) {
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

  if (!("data" in body) || body.data === undefined) {
    return err(400, "data が必要です");
  }
  if (jsonByteSize(body.data) > MAX_DATA_BYTES) {
    return err(413, "data が大きすぎます (上限 256KB)");
  }

  await prisma.gameProgress.upsert({
    where: { userId_game: { userId, game } },
    create: { userId, game, data: body.data as never },
    update: { data: body.data as never },
  });
  return NextResponse.json({ ok: true });
}
