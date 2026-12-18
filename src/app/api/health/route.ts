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

// DB監視がヘッダーなしで読む最小項目。投稿の総件数 (集計値のみ) と
// 復旧マーカーの有無 (真偽値のみ) で、投稿内容・利用者・内部状態は含まない。
// 通常ポーリングでも毎回 COUNT(*) しないよう、診断と同じ5分キャッシュにする。
type PublicDiagnostics = { restoreMarker: boolean | null; postCount: number | null };
let publicDiagCache: { at: number; data: PublicDiagnostics } | null = null;

async function getPublicDiagnostics(): Promise<PublicDiagnostics> {
  if (publicDiagCache && Date.now() - publicDiagCache.at < DIAG_TTL_MS) {
    return publicDiagCache.data;
  }
  const [posts, marker] = await Promise.allSettled([
    prisma.$queryRawUnsafe(`SELECT COUNT(*)::int AS "count" FROM "Post"`),
    prisma.$queryRawUnsafe(
      `SELECT 1 FROM "XcordRestoreRun" WHERE "id" = 'b2-logical-restore-v1' LIMIT 1`,
    ),
  ]);
  const postRow = posts.status === "fulfilled" ? (posts.value as any)?.[0] : null;
  const data: PublicDiagnostics = {
    restoreMarker:
      marker.status === "fulfilled" ? Array.isArray(marker.value) && marker.value.length > 0 : null,
    postCount: typeof postRow?.count === "number" ? postRow.count : null,
  };
  publicDiagCache = { at: Date.now(), data };
  return data;
}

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
      {
        status: "error",
        db: "unreachable",
        time: new Date().toISOString(),
        restoreMarker: null,
        postCount: null,
      },
      { status: 503 },
    );
  }
  // 詳細診断 (最古/最新投稿・バックアップ滞留・復旧進捗など) は公開しない。
  // 内部シークレット付き、または管理者が ?detail=1 付きで開いたときだけ返す。
  // ただし DB監視に必要な restoreMarker / postCount だけは通常応答にも含める
  // (監視はヘッダーを付けないため、detail 限定だと復旧完了を検知できない)。
  // 通常のポーリング (DbDownBanner・Render ヘルスチェック・監視) は管理者判定
  // (DB 参照) を走らせない。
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
  const publicDiagnostics = await getPublicDiagnostics();
  const base = {
    status: "ok",
    db: "ok",
    time: new Date().toISOString(),
    ...publicDiagnostics,
  };
  if (!showDetail) return NextResponse.json(base);
  // 復旧の状態を外部から確認できるようにする（2026-11-18 の復旧不完全を受けて）。
  // 失敗してもヘルス自体は ok のまま（診断情報だけ欠ける）。
  let postMaxCreatedAt: string | null = null;
  try {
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
    postMaxCreatedAt,
    ...(await getDiagnostics()),
    // 監視が読む2項目は通常応答と同じ値に揃える (キャッシュ時点のずれ防止)。
    ...publicDiagnostics,
  });
}
