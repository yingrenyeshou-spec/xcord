// P0-8: ヘルスチェックは DB 到達も確認する。従来の { status: "ok" } だけでは
// Render のヘルスチェックが「DB に繋がらないのに起動済み」と誤判定した。
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";

export async function GET() {
  try {
    await prisma.$queryRaw`SELECT 1`;
  } catch {
    return NextResponse.json(
      { status: "error", db: "unreachable", time: new Date().toISOString() },
      { status: 503 },
    );
  }
  // 復旧の状態を外部から確認できるようにする（2026-11-18 の復旧不完全を受けて）。
  // 失敗してもヘルス自体は ok のまま（診断情報だけ欠ける）。
  let restoreMarker: boolean | null = null;
  let postMaxCreatedAt: string | null = null;
  try {
    const marker = await prisma.$queryRawUnsafe(
      `SELECT 1 FROM "XcordRestoreRun" WHERE "id" = 'b2-logical-restore-v1' LIMIT 1`,
    );
    restoreMarker = Array.isArray(marker) && marker.length > 0;
    const newest = await prisma.$queryRawUnsafe(
      `SELECT MAX("createdAt") AS "max" FROM "Post"`,
    );
    const max = (newest as any)?.[0]?.max;
    postMaxCreatedAt = max ? new Date(max).toISOString() : null;
  } catch {
    // 診断情報なしでもヘルスは返す
  }
  return NextResponse.json({
    status: "ok",
    db: "ok",
    time: new Date().toISOString(),
    restoreMarker,
    postMaxCreatedAt,
  });
}
