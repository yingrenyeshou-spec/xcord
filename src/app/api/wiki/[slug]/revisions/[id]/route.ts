// xcord Wiki: 版の詳細 (2026-12-09 Team A)。
// 他ページの revision id は 404。draft ページの版は作成者本人・管理者のみ。
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { canViewWikiPage, getWikiViewer, wikiAuthorSelect } from "@/lib/wiki";

export async function GET(_req: Request, { params }: { params: Promise<{ slug: string; id: string }> }) {
  const { slug, id } = await params;
  const page = await prisma.wikiPage.findUnique({ where: { slug }, select: { id: true, status: true, createdById: true, deletedAt: true } });
  if (!page || page.deletedAt) return NextResponse.json({ error: "ページが見つかりません" }, { status: 404 });

  const viewer = await getWikiViewer();
  if (!canViewWikiPage(page, viewer)) {
    return NextResponse.json({ error: "ページが見つかりません" }, { status: 404 });
  }

  const revision = await prisma.wikiRevision.findFirst({
    where: { id, pageId: page.id },
    include: { editor: { select: wikiAuthorSelect } },
  });
  if (!revision) return NextResponse.json({ error: "版が見つかりません" }, { status: 404 });

  return NextResponse.json({
    id: revision.id,
    content: revision.content,
    editSummary: revision.editSummary,
    editor: revision.editor,
    createdAt: revision.createdAt,
  });
}
