import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { pairIds } from "@/lib/friends";

// PATCH /api/friends/request/by-id/[id] → 申請に対する承認/却下
// body.action = "accept" | "reject" | "cancel"
export async function PATCH(req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const me = session.user.id;

  const body = await req.json().catch(() => ({}));
  const action = String(body.action || "");
  const fr = await prisma.friendRequest.findUnique({ where: { id: params.id } });
  if (!fr || fr.status !== "pending") return NextResponse.json({ error: "申請が見つかりません" }, { status: 404 });

  if (action === "cancel") {
    if (fr.senderId !== me) return NextResponse.json({ error: "申請者のみキャンセル可能" }, { status: 403 });
    await prisma.friendRequest.update({ where: { id: fr.id }, data: { status: "rejected", resolvedAt: new Date() } });
    return NextResponse.json({ ok: true });
  }
  if (action === "reject") {
    if (fr.receiverId !== me) return NextResponse.json({ error: "受信者のみ拒否可能" }, { status: 403 });
    await prisma.friendRequest.update({ where: { id: fr.id }, data: { status: "rejected", resolvedAt: new Date() } });
    return NextResponse.json({ ok: true });
  }
  if (action === "accept") {
    if (fr.receiverId !== me) return NextResponse.json({ error: "受信者のみ承認可能" }, { status: 403 });
    const [userAId, userBId] = pairIds(fr.senderId, fr.receiverId);
    await prisma.$transaction([
      prisma.friendship.upsert({
        where: { userAId_userBId: { userAId, userBId } },
        update: {},
        create: { userAId, userBId, source: "manual" },
      }),
      prisma.friendRequest.update({ where: { id: fr.id }, data: { status: "accepted", resolvedAt: new Date() } }),
    ]);
    return NextResponse.json({ ok: true });
  }
  return NextResponse.json({ error: "action は accept | reject | cancel" }, { status: 400 });
}
