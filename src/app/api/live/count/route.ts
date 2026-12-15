import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

// ナビのライブバッジ用。配信中（全体公開＋自分）の件数だけを軽く返す。
// 一覧API (/api/live/rooms) は LiveKit 照会を含むためポーリングには使わない。
export async function GET() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const count = await prisma.liveStream.count({
    where: {
      status: "live",
      OR: [{ visibility: "public" }, { creatorId: session.user.id }],
    },
  }).catch(() => 0);
  return NextResponse.json({ count }, { headers: { "Cache-Control": "no-store" } });
}
