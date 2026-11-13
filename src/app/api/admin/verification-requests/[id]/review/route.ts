import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAdminSession } from "@/lib/requireAdmin";

// 管理者用：認証バッジ申請の審査。承認すると User.isVerified を付与する。
export async function POST(req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  // C5: JWT クレームではなく DB の isAdmin を再確認する (降格したら即座に権限を失う)。
  const session = await requireAdminSession();
  if (!session) return NextResponse.json({ error: "管理者専用です" }, { status: 403 });
  const body = await req.json().catch(() => ({}));
  const action = body.action;
  if (action !== "approve" && action !== "reject") {
    return NextResponse.json({ error: "action が不正です" }, { status: 400 });
  }
  const request = await prisma.verificationRequest.findUnique({ where: { id: params.id } });
  if (!request) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  if (request.status !== "pending") {
    return NextResponse.json({ error: "すでに審査済みです" }, { status: 400 });
  }
  const note = typeof body.note === "string" ? body.note.trim().slice(0, 500) : null;
  const updated = await prisma.verificationRequest.update({
    where: { id: params.id },
    data: {
      status: action === "approve" ? "approved" : "rejected",
      adminNote: note || null,
      reviewedBy: session.user.id,
      reviewedAt: new Date(),
    },
  });
  if (action === "approve") {
    await prisma.user.update({ where: { id: request.userId }, data: { isVerified: true } });
  }
  return NextResponse.json(updated);
}
