import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { decrypt } from "@/lib/dmCrypto";
import { notExpiredWhere } from "@/lib/dmPrivacy";

// GET /api/dm/requests → 自分宛てのメッセージ申請一覧（pending のみ）
export async function GET() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const me = session.user.id;

  const reqs = await prisma.dMRequest.findMany({
    where: { toUserId: me, status: "pending" },
    orderBy: { createdAt: "desc" },
    include: { fromUser: { select: { id: true, username: true, displayName: true, avatarUrl: true } } },
  });
  const previews = await Promise.all(
    reqs.map((r) =>
      prisma.directMessage.findFirst({
        where: { senderId: r.fromUserId, receiverId: me, AND: [notExpiredWhere()] },
        orderBy: { createdAt: "asc" },
        select: { content: true, createdAt: true },
      })
    )
  );
  return NextResponse.json({
    requests: reqs.map((r, i) => ({ fromUser: r.fromUser, preview: decrypt(previews[i]?.content || ""), createdAt: r.createdAt })),
  });
}

// POST /api/dm/requests  body: { fromUserId, action: "accept" | "decline" }
export async function POST(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const me = session.user.id;
  const body = await req.json().catch(() => ({}));
  const fromUserId = typeof body.fromUserId === "string" ? body.fromUserId : "";
  const action = body.action;
  if (!fromUserId || (action !== "accept" && action !== "decline")) {
    return NextResponse.json({ error: "指定が不正です" }, { status: 400 });
  }
  const request = await prisma.dMRequest.findUnique({ where: { fromUserId_toUserId: { fromUserId, toUserId: me } } });
  if (!request) return NextResponse.json({ error: "申請が見つかりません" }, { status: 404 });
  if (request.status !== "pending") return NextResponse.json({ ok: true, status: request.status });

  const updated = await prisma.dMRequest.update({
    where: { id: request.id },
    data: { status: action === "accept" ? "accepted" : "declined" },
    select: { status: true },
  });
  return NextResponse.json({ ok: true, status: updated.status });
}
