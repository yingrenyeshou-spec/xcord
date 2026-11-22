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

  // 2026-11-22 1341 #9: ブロック関係では申請の有無・状態・方向が読めないようにする。
  // 承認 POST 側は 11-21 #7 で修正済みだったが、GET 側に確認が無く、ブロックした側・
  // された側のどちらからでも {status, direction} が読めた。
  const targetUser = await prisma.user.findUnique({ where: { id: other }, select: { id: true } });
  if (!targetUser) return NextResponse.json({ error: "ユーザーが見つかりません" }, { status: 404 });
  const block = await prisma.block.findFirst({
    where: {
      OR: [
        { blockerId: me, blockedId: other },
        { blockerId: other, blockedId: me },
      ],
    },
    select: { id: true },
  });
  if (block) return NextResponse.json({ error: "ブロック関係のため表示できません" }, { status: 403 });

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
