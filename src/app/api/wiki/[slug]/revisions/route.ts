// xcord Wiki: 版履歴一覧 (2026-12-09 Team A、2026-12-11 改善第1波)。
// content は含めない。新しい順 (createdAt desc, id desc)。
// ?cursor=<revision id>&limit=20 (既定 20・上限 50) でページングする。
// レスポンスは { revisions, nextCursor, totalCount }。
// draft ページの履歴は作成者本人・管理者のみ (ページ閲覧と同じ可視性)。
// 削除済みページは 404。
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { canViewWikiPage, getWikiViewer, wikiAuthorSelect } from "@/lib/wiki";

export async function GET(req: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const page = await prisma.wikiPage.findUnique({
    where: { slug },
    select: { id: true, status: true, createdById: true, deletedAt: true },
  });
  if (!page || page.deletedAt) return NextResponse.json({ error: "ページが見つかりません" }, { status: 404 });

  const viewer = await getWikiViewer();
  if (!canViewWikiPage(page, viewer)) {
    return NextResponse.json({ error: "ページが見つかりません" }, { status: 404 });
  }

  const { searchParams } = new URL(req.url);
  const rawLimit = Number.parseInt(searchParams.get("limit") ?? "", 10);
  const limit = Number.isFinite(rawLimit) && rawLimit >= 1 ? Math.min(rawLimit, 50) : 20;
  const cursorParam = searchParams.get("cursor");

  // cursor は前回返した最後の revision の id。その版より古いものだけ返す。
  let cursorWhere: { OR: [{ createdAt: { lt: Date } }, { createdAt: Date; id: { lt: string } }] } | {} = {};
  if (cursorParam) {
    const cursorRevision = await prisma.wikiRevision.findFirst({
      where: { id: cursorParam, pageId: page.id },
      select: { createdAt: true, id: true },
    });
    if (!cursorRevision) {
      return NextResponse.json({ error: "カーソルが不正です" }, { status: 400 });
    }
    cursorWhere = {
      OR: [
        { createdAt: { lt: cursorRevision.createdAt } },
        { createdAt: cursorRevision.createdAt, id: { lt: cursorRevision.id } },
      ],
    };
  }

  const take = limit + 1;
  const [revisions, totalCount] = await Promise.all([
    prisma.wikiRevision.findMany({
      where: { pageId: page.id, ...cursorWhere },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take,
      include: { editor: { select: wikiAuthorSelect } },
    }),
    prisma.wikiRevision.count({ where: { pageId: page.id } }),
  ]);
  const hasMore = revisions.length > limit;
  const pageRows = hasMore ? revisions.slice(0, limit) : revisions;
  const last = pageRows[pageRows.length - 1];
  return NextResponse.json({
    revisions: pageRows.map((r) => ({
      id: r.id,
      editor: r.editor,
      charsAdded: r.charsAdded,
      editSummary: r.editSummary,
      createdAt: r.createdAt,
    })),
    nextCursor: hasMore && last ? last.id : null,
    totalCount,
  });
}
