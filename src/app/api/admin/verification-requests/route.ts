import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAdminSession } from "@/lib/requireAdmin";

// 管理者用：認証バッジ申請の一覧（未審査＋直近の審査済み）。
export async function GET() {
  // C5: JWT クレームではなく DB の isAdmin を再確認する (降格したら即座に権限を失う)。
  if (!(await requireAdminSession())) return NextResponse.json({ error: "管理者専用です" }, { status: 403 });
  const requests = await prisma.verificationRequest.findMany({
    orderBy: { createdAt: "desc" },
    take: 50,
    include: {
      user: { select: { id: true, username: true, displayName: true, avatarUrl: true, isVerified: true, bio: true, createdAt: true } },
      reviewer: { select: { username: true, displayName: true } },
    },
  });
  // 未審査を先に、その後は新しい順。
  requests.sort((a, b) => (a.status === "pending" ? 0 : 1) - (b.status === "pending" ? 0 : 1));
  return NextResponse.json(requests);
}
