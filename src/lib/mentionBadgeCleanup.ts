// 2026-12-12 連続スイープ 2341 #26: ブロック/ミュート時に相手 actor の
// 通知行を消すだけでは、チャンネルメンションの赤バッジ
// (MentionReadState.count) が残り続けた。消す未読チャンネルメンション
// (type=mention・serverId あり・entityId=channelId・read=false) を
// チャンネル別に数え、通知行の削除前にその分だけ減算する。
// 既読分は count に含まれていない (既読化で count=0 になる) ため
// 減算しない。減算方式は notifications/[id]/route.ts と同じ
// (decrement → 0以下なら count=0・read=true)。
import { prisma } from "./prisma";

export async function decrementMentionBadgesForActor(
  recipientId: string,
  actorId: string
): Promise<void> {
  const groups = await prisma.notification
    .groupBy({
      by: ["entityId"],
      where: {
        recipientId,
        actorId,
        type: "mention",
        read: false,
        serverId: { not: null },
        entityId: { not: null },
      },
      _count: { _all: true },
    })
    .catch(() => [] as { entityId: string | null; _count: { _all: number } }[]);
  for (const g of groups) {
    if (!g.entityId || g._count._all <= 0) continue;
    await prisma.mentionReadState
      .updateMany({
        where: { userId: recipientId, channelId: g.entityId },
        data: { count: { decrement: g._count._all } },
      })
      .catch(() => null);
    await prisma.mentionReadState
      .updateMany({
        where: { userId: recipientId, channelId: g.entityId, count: { lte: 0 } },
        data: { count: 0, read: true },
      })
      .catch(() => null);
  }
}
