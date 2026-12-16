// xcord Wiki: 被リンク (この記事にリンクしている記事)。
// GET /api/wiki/[slug]/backlinks -> { pages: [{ slug, title }] } 最大30件。
// 本文中の [[slug]] / [[slug|表示]] への部分一致で探す (スキーマ変更なし)。
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getClientIp } from "@/lib/clientIp";
import { isRateLimited } from "@/lib/rateLimit";
import { escapeLikePattern } from "@/lib/likeEscape";
import { canViewWikiPage, getWikiViewer } from "@/lib/wiki";

export async function GET(req: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const viewer = await getWikiViewer();
  if (isRateLimited(`wiki-backlinks:${viewer.userId ?? `ip:${getClientIp(req.headers)}`}`, 30, 60_000)) {
    return NextResponse.json({ error: "リクエストが多すぎます" }, { status: 429 });
  }
  const page = await prisma.wikiPage.findUnique({
    where: { slug },
    select: { id: true, status: true, createdById: true, deletedAt: true },
  });
  if (!page || page.deletedAt || !canViewWikiPage(page, viewer)) {
    return NextResponse.json({ error: "ページが見つかりません" }, { status: 404 });
  }
  const s = escapeLikePattern(slug);
  const rows = await prisma.wikiPage.findMany({
    where: {
      id: { not: page.id },
      deletedAt: null,
      status: "published",
      OR: [
        { content: { contains: `[[${s}]]`, mode: "insensitive" } },
        { content: { contains: `[[${s}|`, mode: "insensitive" } },
      ],
    },
    orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
    take: 30,
    select: { slug: true, title: true },
  });
  return NextResponse.json({ pages: rows });
}
