// GET /api/music-download/quota: 今日のダウンロード残り枠。
import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { getMusicQuota } from "@/lib/musicDownloadServer";
import { prismaErrorResponse } from "@/lib/apiErrors";
import { isRateLimited } from "@/lib/rateLimit";

export async function GET() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-12-17 連続スイープ 1741 #9: quota取得にRLが無かった。
  if (isRateLimited(`music-download-quota:${session.user.id}`, 30, 60_000)) {
    return NextResponse.json({ error: "操作が多すぎます。少し待ってください" }, { status: 429 });
  }
  try {
    return NextResponse.json(await getMusicQuota(session.user.id));
  } catch (err) {
    return prismaErrorResponse(err, "music-download quota");
  }
}
