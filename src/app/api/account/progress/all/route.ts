// GET /api/account/progress/all → { ok, progress: { [game]: data } }
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireUserId, unauth } from "@/lib/accountSyncServer";

export async function GET() {
  const userId = await requireUserId();
  if (!userId) return unauth();

  const rows = await prisma.gameProgress.findMany({ where: { userId } });
  // 2026-11-27 連続スイープ #16: 素の {} だと "__proto__" キーがプロパティに
  // ならず読み戻しで消える (保存は通る)。プロトタイプ無しのオブジェクトを使う。
  const progress: Record<string, unknown> = Object.create(null);
  for (const row of rows) progress[row.game] = row.data;
  return NextResponse.json({ ok: true, progress });
}
