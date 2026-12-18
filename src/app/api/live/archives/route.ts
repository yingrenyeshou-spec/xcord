import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { getLiveArchiveUsage } from "@/lib/liveArchive";

export async function GET() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  if (isRateLimited(`live-archives:${session.user.id}`, 30, 60_000)) {
    return NextResponse.json({ error: "アーカイブ一覧の取得回数が多すぎます" }, { status: 429 });
  }
  const rows = await prisma.liveStream.findMany({
    where: {
      creatorId: session.user.id,
      // 配信中のルームも含める: 「録画中」の状態をアーカイブ一覧で見せるため。
      // disabled (アーカイブ無効・予約キャンセル) は対象外。
      status: { in: ["live", "ended"] },
      archiveEnabled: true,
      archiveStatus: { in: ["waiting", "starting", "recording", "ready", "processing", "failed", "unavailable"] },
    },
    orderBy: [{ endedAt: "desc" }, { createdAt: "desc" }],
    take: 50,
    select: {
      id: true, title: true, description: true, category: true, thumbnailUrl: true,
      tags: true, createdAt: true, startedAt: true, endedAt: true, status: true,
      archiveStatus: true, archiveError: true, archiveReadyAt: true,
      archiveFileSizeBytes: true,
    },
  });
  const usage = await getLiveArchiveUsage(session.user.id);
  return NextResponse.json({
    usage,
    archives: rows.map((row) => ({
      ...row,
      archiveFileSizeBytes: row.archiveFileSizeBytes?.toString() ?? null,
    })),
  }, { headers: { "Cache-Control": "no-store" } });
}
