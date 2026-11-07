import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

// GET /api/unread
// サイドバー/サーバーレール/モバイルナビの「メッセージ」赤バッジ用の未読集計。
// DM(相手ごと)+ 不在着信 + グループDM(グループごと)をまとめて返す。
export async function GET() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const me = session.user.id;

  const [dmGroups, missedCalls, memberships] = await Promise.all([
    prisma.directMessage.groupBy({
      by: ["senderId"],
      where: { receiverId: me, read: false },
      _count: { _all: true },
    }),
    prisma.dMCallLog.groupBy({
      by: ["fromId"],
      where: { toId: me, status: "missed", calleeSeenAt: null, endedAt: { not: null } },
      _count: { _all: true },
    }),
    prisma.groupMember.findMany({
      where: { userId: me },
      select: { conversationId: true, lastReadAt: true, notifyLevel: true },
    }),
  ]);

  const dmByUser: Record<string, number> = {};
  for (const g of dmGroups) dmByUser[g.senderId] = (dmByUser[g.senderId] || 0) + g._count._all;
  for (const c of missedCalls) dmByUser[c.fromId] = (dmByUser[c.fromId] || 0) + c._count._all;

  const groupCounts = await Promise.all(
    memberships.map((m) =>
      prisma.groupMessage.count({
        where: { conversationId: m.conversationId, createdAt: { gt: m.lastReadAt }, senderId: { not: me } },
      })
    )
  );
  const groupById: Record<string, number> = {};
  memberships.forEach((m, i) => {
    // 通知OFFのグループは数字バッジに含めない(Discordのミュートと同じ扱い。一覧側では太字表示される)
    if (groupCounts[i] > 0 && m.notifyLevel !== "none") groupById[m.conversationId] = groupCounts[i];
  });

  const dmTotal = Object.values(dmByUser).reduce((a, b) => a + b, 0);
  const groupTotal = Object.values(groupById).reduce((a, b) => a + b, 0);
  return NextResponse.json({ dmByUser, dmTotal, groupById, groupTotal, messageTotal: dmTotal + groupTotal });
}
