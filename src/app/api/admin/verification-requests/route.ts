import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAdminSession } from "@/lib/requireAdmin";

const INCLUDE = {
  user: { select: { id: true, username: true, displayName: true, avatarUrl: true, isVerified: true, bio: true, createdAt: true } },
  reviewer: { select: { username: true, displayName: true } },
};

// 管理者用：認証バッジ申請の一覧（未審査＋直近の審査済み）。
// 2026-12-17 日次 #6: 従来は新しい順50件を取ってから pending 優先ソート
// していたため、審査済みが50件あると古い未審査が一覧・件数から消えた。
// pending は別クエリで古い順に取得し（古い申請が埋もれない）、件数と
// カーソルも返す。審査済みは直近50件を別に返す。
export async function GET(req: Request) {
  // C5: JWT クレームではなく DB の isAdmin を再確認する (降格したら即座に権限を失う)。
  if (!(await requireAdminSession())) return NextResponse.json({ error: "管理者専用です" }, { status: 403 });
  const url = new URL(req.url);
  const pendingCursor = url.searchParams.get("pendingCursor") || undefined;
  let pending;
  try {
    pending = await prisma.verificationRequest.findMany({
      where: { status: "pending" },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: 50,
      ...(pendingCursor ? { cursor: { id: pendingCursor }, skip: 1 } : {}),
      include: INCLUDE,
    });
  } catch (e: any) {
    if (e?.code === "P2025") return NextResponse.json({ error: "指定されたカーソルが見つかりません" }, { status: 400 });
    throw e;
  }
  const [pendingTotal, reviewed] = await Promise.all([
    prisma.verificationRequest.count({ where: { status: "pending" } }),
    prisma.verificationRequest.findMany({
      where: { status: { not: "pending" } },
      orderBy: { createdAt: "desc" },
      take: 50,
      include: INCLUDE,
    }),
  ]);
  const pendingNextCursor = pending.length === 50 ? pending[pending.length - 1].id : null;
  return NextResponse.json({ pending, reviewed, pendingTotal, pendingNextCursor });
}
