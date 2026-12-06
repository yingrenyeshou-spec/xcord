// B5: 自分宛てのフォロー申請 (pending) 一覧。鍵アカウントの所有者が
// 設定画面から承認・拒否するために使う。
import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";

export async function GET() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-12-06 連続スイープ 0741 #11: 他の読み取り系と同じユーザー単位
  // 30回/分のバケットを付ける。ついでに take 上限も付ける (従来は全件返却)。
  if (isRateLimited(`follow-requests:${session.user.id}`, 30, 60_000)) {
    return NextResponse.json({ error: "取得回数が多すぎます。少し待ってください" }, { status: 429 });
  }

  const requests = await prisma.followRequest.findMany({
    where: { targetId: session.user.id, status: "pending" },
    orderBy: { createdAt: "desc" },
    take: 100,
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
