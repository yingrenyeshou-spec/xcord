// B5: 自分宛てのフォロー申請 (pending) 一覧。鍵アカウントの所有者が
// 設定画面から承認・拒否するために使う。
import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

export async function GET() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });

  const requests = await prisma.followRequest.findMany({
    where: { targetId: session.user.id, status: "pending" },
    orderBy: { createdAt: "desc" },
    include: {
      requester: {
        select: { id: true, username: true, displayName: true, avatarUrl: true, isVerified: true },
      },
    },
  });
  // 2026-11-21 B2 (0741 #2): ブロック関係のある申請は一覧に出さない。
  const requesterIds = Array.from(new Set(requests.map((r) => r.requesterId)));
  const blocks = requesterIds.length
    ? await prisma.block.findMany({
        where: {
          OR: [
            { blockerId: session.user.id, blockedId: { in: requesterIds } },
            { blockerId: { in: requesterIds }, blockedId: session.user.id },
          ],
        },
        select: { blockerId: true, blockedId: true },
      })
    : [];
  const blockedRequesters = new Set(blocks.map((b) => (b.blockerId === session.user.id ? b.blockedId : b.blockerId)));
  return NextResponse.json(requests.filter((r) => !blockedRequesters.has(r.requesterId)));
}
