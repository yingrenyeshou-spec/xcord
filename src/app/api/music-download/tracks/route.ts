// GET /api/music-download/tracks: 自分のダウンロード済み曲一覧 (新しい順)。
import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { prismaErrorResponse } from "@/lib/apiErrors";

export async function GET() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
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
