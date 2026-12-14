// xcord Wiki: 最近の更新 (2026-12-14 Wiki品質改善)。
// GET /api/wiki/recent?limit=30
//   -> { revisions: [{ id, slug, title, editor, charsAdded, editSummary, createdAt }] }
// revision の新しい順。draft・削除済み記事の revision は出さない
// (管理者・作成者でも同じ。最近の更新は公開記事の動きを見る画面用)。
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getClientIp } from "@/lib/clientIp";
import { isRateLimited } from "@/lib/rateLimit";
import { getWikiViewer, wikiAuthorSelect } from "@/lib/wiki";

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const viewer = await getWikiViewer();
  // wiki/top・一覧と同じ 30回/分 (ゲストはIP基準)。
  if (isRateLimited(`wiki-recent:${viewer.userId ?? `ip:${getClientIp(req.headers)}`}`, 30, 60_000)) {
    return NextResponse.json({ error: "リクエストが多すぎます。しばらくしてから再度お試しください" }, { status: 429 });
  }
  const rawLimit = Number.parseInt(searchParams.get("limit") ?? "", 10);
  const limit = Number.isFinite(rawLimit) && rawLimit >= 1 ? Math.min(rawLimit, 50) : 30;

  const revisions = await prisma.wikiRevision.findMany({
    where: { page: { status: "published", deletedAt: null } },
    // 同時刻の revision でも順序が安定するよう id を第2キーにする。
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: limit,
    select: {
      id: true,
      charsAdded: true,
      editSummary: true,
      createdAt: true,
      editor: { select: wikiAuthorSelect },
      page: { select: { slug: true, title: true } },
    },
  });

  return NextResponse.json({
    revisions: revisions.map((r) => ({
      id: r.id,
      slug: r.page.slug,
      title: r.page.title,
      editor: r.editor,
      charsAdded: r.charsAdded,
      editSummary: r.editSummary,
      createdAt: r.createdAt,
    })),
  });
}
