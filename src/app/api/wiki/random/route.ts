// xcord Wiki: ランダム記事 (2026-12-14 Wiki品質改善)。
// 公開記事 (published・未削除) からランダムに1件返す。
// GET /api/wiki/random -> { slug, title } / 公開記事が無ければ 404。
// draft は作成者・管理者でも対象にしない (「おまかせ表示」は公開記事用)。
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getClientIp } from "@/lib/clientIp";
import { isRateLimited } from "@/lib/rateLimit";
import { getWikiViewer } from "@/lib/wiki";

export async function GET(req: Request) {
  const viewer = await getWikiViewer();
  // wiki/top・一覧と同じ 30回/分 (ゲストはIP基準)。
  if (isRateLimited(`wiki-random:${viewer.userId ?? `ip:${getClientIp(req.headers)}`}`, 30, 60_000)) {
    return NextResponse.json({ error: "リクエストが多すぎます。しばらくしてから再度お試しください" }, { status: 429 });
  }

  const where = { status: "published", deletedAt: null };
  // 件数を数えてランダムな位置を1件取る (ORDER BY random() の全件
  // ソートを避ける)。数えた直後に削除・非公開化されると位置がずれて
  // 空振りし得るため、最大3回まで数え直す。
  for (let attempt = 0; attempt < 3; attempt++) {
    const count = await prisma.wikiPage.count({ where });
    if (count === 0) break;
    const page = await prisma.wikiPage.findFirst({
      where,
      orderBy: { id: "asc" },
      skip: Math.floor(Math.random() * count),
      select: { slug: true, title: true },
    });
    if (page) {
      return NextResponse.json(
        { slug: page.slug, title: page.title },
        // ランダム結果をブラウザ・中間キャッシュに残さない。
        { headers: { "Cache-Control": "no-store" } },
      );
    }
  }
  return NextResponse.json({ error: "公開記事がありません" }, { status: 404 });
}
