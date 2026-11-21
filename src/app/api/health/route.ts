// P0-8: ヘルスチェックは DB 到達も確認する。従来の { status: "ok" } だけでは
// Render のヘルスチェックが「DB に繋がらないのに起動済み」と誤判定した。
import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { secretsEqual } from "@/lib/internalAuth";

// 復旧・バックアップの診断フィールドは5分キャッシュする。
// health は DbDownBanner から30秒ごとに叩かれるため、毎回 COUNT(*) しない。
let diagCache: { at: number; data: Record<string, unknown> } | null = null;
const DIAG_TTL_MS = 5 * 60 * 1000;

async function getDiagnostics(): Promise<Record<string, unknown>> {
  if (diagCache && Date.now() - diagCache.at < DIAG_TTL_MS) return diagCache.data;
  const data: Record<string, unknown> = {};
  // 投稿の件数と最古日時。欠損が戻ったかどうかは postCount の増加で分かる。
  try {
    const posts = await prisma.$queryRawUnsafe(
      `SELECT COUNT(*)::int AS "count", MIN("createdAt") AS "min", MAX("createdAt") AS "max" FROM "Post"`,
    );
    const p = (posts as any)?.[0];
    if (p) {
      data.postCount = p.count;
      data.postMinCreatedAt = p.min ? new Date(p.min).toISOString() : null;
    }
  } catch {
    // 診断情報なしでもヘルスは返す
  }
  // バックアップキュー: 未送信の BackupEvent が溜まっていると
  // バックアップワーカーが止まっている疑い。uploadedAt のインデックスがある。
  try {
    const q = await prisma.$queryRawUnsafe(
      `SELECT COUNT(*)::int AS "count", MAX("changedAt") AS "max" FROM "BackupEvent" WHERE "uploadedAt" IS NULL`,
    );
    const row = (q as any)?.[0];
    if (row) {
      data.backupQueue = {
        unuploaded: row.count,
        newestChangedAt: row.max ? new Date(row.max).toISOString() : null,
      };
    }
  } catch {
    // 診断情報なしでもヘルスは返す
  }
  // イベントリプレイの境目。進んでいれば復旧が進行中。
  try {
    const prog = await prisma.$queryRawUnsafe(
      `SELECT "lastEventKey", "updatedAt" FROM "XcordRestoreProgress" WHERE "id" = 'events' LIMIT 1`,
    );
    const row = (prog as any)?.[0];
    data.restoreProgress = row
      ? { lastEventKey: row.lastEventKey, updatedAt: new Date(row.updatedAt).toISOString() }
      : null;
  } catch {
    // 診断情報なしでもヘルスは返す
  }
  diagCache = { at: Date.now(), data };
  return data;
}

export async function GET(req: Request) {
  try {
    await prisma.$queryRaw`SELECT 1`;
  } catch {
    return NextResponse.json(
      { status: "error", db: "unreachable", time: new Date().toISOString() },
      { status: 503 },
    );
  }
  // 診断情報 (投稿数・最古/最新投稿・バックアップ滞留・復旧状況) は公開しない。
  // 内部シークレット付き、または管理者が ?detail=1 付きで開いたときだけ返す。
  // 通常のポーリング (DbDownBanner・Render ヘルスチェック・監視) は管理者判定
  // (DB 参照) を走らせない。診断を読む監視は x-internal-secret ヘッダー
  // (INTERNAL_API_SECRET と同じ値) を付けること。
  const url = new URL(req.url);
  let showDetail = secretsEqual(req.headers.get("x-internal-secret"), process.env.INTERNAL_API_SECRET);
  if (!showDetail && url.searchParams.get("detail") === "1") {
    const session = await getServerSession(authOptions);
    if (session?.user?.id) {
      const me = await prisma.user
        .findUnique({ where: { id: session.user.id }, select: { isAdmin: true } })
        .catch(() => null);
      showDetail = !!me?.isAdmin;
    }
  }
  const base = { status: "ok", db: "ok", time: new Date().toISOString() };
  if (!showDetail) return NextResponse.json(base);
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
    ...base,
    restoreMarker,
    postMaxCreatedAt,
    ...(await getDiagnostics()),
  });
}
