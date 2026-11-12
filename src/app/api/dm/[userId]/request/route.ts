import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

// GET /api/dm/[userId]/request → 自分と相手の間のメッセージ申請の状態。
// { status: "pending" | "accepted" | "declined" | null, direction: "incoming" | "outgoing" | null }
export async function GET(_req: Request, context: { params: Promise<{ userId: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const me = session.user.id;
  const other = params.userId;

  const request = await prisma.dMRequest.findFirst({
    where: { OR: [{ fromUserId: me, toUserId: other }, { fromUserId: other, toUserId: me }] },
    select: { status: true, fromUserId: true },
  });
  if (!request) return NextResponse.json({ status: null, direction: null });
  return NextResponse.json({
    status: request.status,
    direction: request.fromUserId === me ? "outgoing" : "incoming",
  });
}
