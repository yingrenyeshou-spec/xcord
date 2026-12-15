import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { retryLiveArchive } from "@/lib/liveArchive";

export const runtime = "nodejs";
type Ctx = { params: Promise<{ id: string }> };

export async function POST(_req: Request, context: Ctx) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  if (isRateLimited(`live-archive-retry:${session.user.id}`, 3, 60_000)) {
    return NextResponse.json({ error: "再試行が多すぎます。少し待ってください" }, { status: 429 });
  }
  const { id } = await context.params;
  try {
    await retryLiveArchive(id, session.user.id);
    const stream = await prisma.liveStream.findUnique({
      where: { id },
      select: { archiveStatus: true, archiveError: true },
    });
    return NextResponse.json(stream, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "再試行に失敗しました" }, { status: 409 });
  }
}
