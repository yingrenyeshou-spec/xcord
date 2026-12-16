// GET /api/music-download/quota: 今日のダウンロード残り枠。
import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { getMusicQuota } from "@/lib/musicDownloadServer";
import { prismaErrorResponse } from "@/lib/apiErrors";

export async function GET() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  try {
    return NextResponse.json(await getMusicQuota(session.user.id));
  } catch (err) {
    return prismaErrorResponse(err, "music-download quota");
  }
}
