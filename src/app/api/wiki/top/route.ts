// xcord Wiki: トップ記事 (2026-12-09 Team A)。
// 記事スコア = viewCount + charCount/100 (charCount = content の文字数) 順。
// ホームのトレンド下の紹介用。published のみ対象。
import { NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { getClientIp } from "@/lib/clientIp";
import { isRateLimited } from "@/lib/rateLimit";
import { getWikiViewer } from "@/lib/wiki";

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  // 2026-12-10 連続スイープ 0941 #2: 公開・制限なしで全公開 WikiPage に
  // raw SQL ソートを走らせていた。wiki/editors と同じ 30回/分の制限を
  // 付ける (ゲストはIP基準)。
  const viewer = await getWikiViewer();
  if (isRateLimited(`wiki-top:${viewer.userId ?? `ip:${getClientIp(req.headers)}`}`, 30, 60_000)) {
    return NextResponse.json({ error: "リクエストが多すぎます。しばらくしてから再度お試しください" }, { status: 429 });
  }
  const rawLimit = Number.parseInt(searchParams.get("limit") ?? "", 10);
  const limit = Number.isFinite(rawLimit) && rawLimit >= 1 ? Math.min(rawLimit, 50) : 5;

  const rows = await prisma.$queryRaw<
    {
      slug: string;
      title: string;
      summary: string | null;
      viewCount: number;
      charCount: number;
      updatedAt: Date;
    }[]
  >(Prisma.sql`
    SELECT "slug", "title", "summary", "viewCount",
      LENGTH("content") AS "charCount", "updatedAt"
    FROM "WikiPage"
    WHERE "status" = 'published' AND "deletedAt" IS NULL
    ORDER BY ("viewCount" + LENGTH("content") / 100.0) DESC, "id" DESC
    LIMIT ${limit}
  `);

  return NextResponse.json({
    articles: rows.map((r) => ({
      slug: r.slug,
      title: r.title,
      summary: r.summary,
      viewCount: r.viewCount,
      charCount: Number(r.charCount),
      updatedAt: r.updatedAt,
    })),
  });
}
