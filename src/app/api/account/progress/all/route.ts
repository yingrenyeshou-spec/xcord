// GET /api/account/progress/all → { ok, progress: { [game]: data } }
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { err, requireUserId, unauth } from "@/lib/accountSyncServer";
import { isRateLimited } from "@/lib/rateLimit";

export async function GET() {
  const userId = await requireUserId();
  if (!userId) return unauth();
  // 2026-12-12 連続スイープ 2341 #11: 全件取得にも 30回/分の制限
  // (単体 GET と同じバケット)。
  if (isRateLimited(`account:progress-get:${userId}`, 30, 60_000)) {
    return err(429, "進捗の取得回数が多すぎます。しばらく待ってからお試しください");
  }

  const rows = await prisma.gameProgress.findMany({ where: { userId }, take: 100 });
  // 2026-11-27 連続スイープ #16: 素の {} だと "__proto__" キーがプロパティに
  // ならず読み戻しで消える (保存は通る)。プロトタイプ無しのオブジェクトを使う。
  const progress: Record<string, unknown> = Object.create(null);
  for (const row of rows) progress[row.game] = row.data;
  return NextResponse.json({ ok: true, progress });
}
