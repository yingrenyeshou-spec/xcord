// xcord Wiki: 記事の存在確認 (赤リンク判定用)。
// GET /api/wiki/exists?slugs=a,b,c (最大50件) -> { missing: string[] }
// 公開済み・未削除の記事が無い slug を返す。draft の存在は漏らさないため、
// 閲覧できない draft も「無い」扱いにする。
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getClientIp } from "@/lib/clientIp";
import { isRateLimited } from "@/lib/rateLimit";
import { canViewWikiPage, getWikiViewer } from "@/lib/wiki";

export async function GET(req: Request) {
  const viewer = await getWikiViewer();
  if (isRateLimited(`wiki-exists:${viewer.userId ?? `ip:${getClientIp(req.headers)}`}`, 60, 60_000)) {
    return NextResponse.json({ error: "リクエストが多すぎます" }, { status: 429 });
  }
  const raw = new URL(req.url).searchParams.get("slugs") ?? "";
  const slugs = [
    ...new Set(
      raw
        .split(",")
        .map((s) => s.trim().toLowerCase())
        .filter((s) => /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(s) && s.length <= 100),
    ),
  ].slice(0, 50);
  if (slugs.length === 0) return NextResponse.json({ missing: [] });
  const rows = await prisma.wikiPage.findMany({
    where: { slug: { in: slugs }, deletedAt: null },
    select: { slug: true, status: true, createdById: true },
  });
  const found = new Set(rows.filter((r) => canViewWikiPage(r, viewer)).map((r) => r.slug));
  return NextResponse.json({ missing: slugs.filter((s) => !found.has(s)) });
}
