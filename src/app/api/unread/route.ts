import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { countGroupUnread } from "@/lib/unreadCounts";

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

  // P0-10: 従来はグループごとに count を 1 回ずつ発行していた（N+1）。
  // しきい値（グループごとの既読位置）付きの集計クエリ 1 回に置き換える。
  const groupCountsById = await countGroupUnread(
    me,
    memberships.map((m) => ({ conversationId: m.conversationId, since: new Date(m.lastReadAt as Date) }))
  );
  const groupById: Record<string, number> = {};
  for (const m of memberships) {
    // 通知OFFのグループは数字バッジに含めない(Discordのミュートと同じ扱い。一覧側では太字表示される)
    const count = groupCountsById.get(m.conversationId) ?? 0;
    if (count > 0 && m.notifyLevel !== "none") groupById[m.conversationId] = count;
  }

  const dmTotal = Object.values(dmByUser).reduce((a, b) => a + b, 0);
  const groupTotal = Object.values(groupById).reduce((a, b) => a + b, 0);
  return NextResponse.json({ dmByUser, dmTotal, groupById, groupTotal, messageTotal: dmTotal + groupTotal });
}
