// xcord Wiki: カテゴリ一覧 (2026-12-14 Wiki品質改善)。
// GET /api/wiki/categories -> { categories: [{ name, count }], truncated }
// 公開記事 (published・未削除) の本文中 [[カテゴリ:名前]] /
// [[Category:名前]] を数える。count はそのカテゴリを持つ記事数
// (1記事に同じ指定が複数あっても1と数える)。件数の多い順、
// 同数は名前順。
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getClientIp } from "@/lib/clientIp";
import { isRateLimited } from "@/lib/rateLimit";
import { extractWikiCategories, getWikiViewer } from "@/lib/wiki";

// 走査上限。カテゴリ指定のある記事だけを対象にし、更新の新しい順に
// 最大1000件まで読む (本文は最大5万字のため、無制限走査は重い)。
// 上限を超えた場合は truncated: true で知らせる (count は走査分のみ)。
const MAX_SCAN_PAGES = 1000;
// 返却上限 (1記事最大10カテゴリのため、通常はここまで増えない)。
const MAX_CATEGORIES = 500;

export async function GET(req: Request) {
  const viewer = await getWikiViewer();
  // wiki/top・一覧と同じ 30回/分 (ゲストはIP基準)。
  if (isRateLimited(`wiki-categories:${viewer.userId ?? `ip:${getClientIp(req.headers)}`}`, 30, 60_000)) {
    return NextResponse.json({ error: "リクエストが多すぎます。しばらくしてから再度お試しください" }, { status: 429 });
  }

  const pages = await prisma.wikiPage.findMany({
    where: {
      status: "published",
      deletedAt: null,
      // カテゴリ指定の無い記事の本文は読まない。
      OR: [
        { content: { contains: "[[カテゴリ:" } },
        { content: { contains: "[[Category:" } },
      ],
    },
    orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
    take: MAX_SCAN_PAGES + 1,
    select: { content: true },
  });
  const truncated = pages.length > MAX_SCAN_PAGES;
  const scanned = truncated ? pages.slice(0, MAX_SCAN_PAGES) : pages;

  const counts = new Map<string, number>();
  for (const page of scanned) {
    for (const name of extractWikiCategories(page.content)) {
      counts.set(name, (counts.get(name) ?? 0) + 1);
    }
  }
  const categories = [...counts.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    .slice(0, MAX_CATEGORIES);

  return NextResponse.json({ categories, truncated });
}
