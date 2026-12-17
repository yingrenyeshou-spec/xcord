// GET /api/music-download/tracks: 自分のダウンロード済み曲一覧 (新しい順)。
import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { prismaErrorResponse } from "@/lib/apiErrors";
import { isRateLimited } from "@/lib/rateLimit";

export async function GET() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-12-17 連続スイープ 1741 #9: 最大500行/回の一覧取得にRLが無かった。
  if (isRateLimited(`music-download-tracks:${session.user.id}`, 30, 60_000)) {
    return NextResponse.json({ error: "操作が多すぎます。少し待ってください" }, { status: 429 });
  }
  try {
    const tracks = await prisma.userTrack.findMany({
      where: { userId: session.user.id },
      orderBy: { createdAt: "desc" },
      take: 500,
    });
    return NextResponse.json({ tracks });
  } catch (err) {
    return prismaErrorResponse(err, "music-download tracks");
  }
}
