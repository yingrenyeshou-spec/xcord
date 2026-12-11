// xcord Wiki: 版履歴一覧 (2026-12-09 Team A)。
// content は含めない。新しい順、limit 50。
// draft ページの履歴は作成者本人・管理者のみ (ページ閲覧と同じ可視性)。
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { canViewWikiPage, getWikiViewer, wikiAuthorSelect } from "@/lib/wiki";

export async function GET(_req: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const page = await prisma.wikiPage.findUnique({ where: { slug }, select: { id: true, status: true, createdById: true } });
  if (!page) return NextResponse.json({ error: "ページが見つかりません" }, { status: 404 });

  const viewer = await getWikiViewer();
  if (!canViewWikiPage(page, viewer)) {
    return NextResponse.json({ error: "ページが見つかりません" }, { status: 404 });
  }

  const revisions = await prisma.wikiRevision.findMany({
    where: { pageId: page.id },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: 50,
    include: { editor: { select: wikiAuthorSelect } },
  });
  return NextResponse.json({
    revisions: revisions.map((r) => ({
      id: r.id,
      editor: r.editor,
      charsAdded: r.charsAdded,
      editSummary: r.editSummary,
      createdAt: r.createdAt,
    })),
  });
}
