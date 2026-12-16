// GET /api/music-download/search?q=: Amazon Music 検索 (ゲートウェイ経由)。
// 取得済みの曲には owned: true を付ける。ゲートウェイ不通時は 503。
import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { MusicGatewayError, searchGatewayTracks } from "@/lib/musicDownloadServer";

export async function GET(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });

  const q = (new URL(req.url).searchParams.get("q") || "").trim();
  if (!q || q.length > 100) {
    return NextResponse.json({ error: "検索ワードを入力してください" }, { status: 400 });
  }
  if (isRateLimited(`music-download-search:${session.user.id}`, 30, 60_000)) {
    return NextResponse.json(
      { error: "検索が多すぎます。しばらくしてから再度お試しください" },
      { status: 429 }
    );
  }

  try {
    const results = await searchGatewayTracks(q);
    const owned = await prisma.userTrack.findMany({
      where: { userId: session.user.id, asin: { in: results.map((r) => r.asin) } },
      select: { asin: true },
    });
    const ownedAsins = new Set(owned.map((o) => o.asin));
    return NextResponse.json({
      results: results.map((r) => ({ ...r, owned: ownedAsins.has(r.asin) })),
    });
  } catch (err) {
    if (err instanceof MusicGatewayError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return NextResponse.json(
      { error: "現在、曲を取得できません。しばらくしてから再度お試しください" },
      { status: 503 }
    );
  }
}
