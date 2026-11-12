import { prisma } from "./prisma";

// サーバーレールの並び順はフォルダごとのもの (未分類も1グループ)。
// position は「そのフォルダ内での 0, 1, 2, ...」で、全体通しの番号ではない。
// 全体通しにすると、フォルダをまたいだ入れ替えが表示に反映されず
// 「↑↓を押しても順番が変わらない」ように見える。
export async function nextServerPosition(userId: string, folderId: string | null): Promise<number> {
  // 同時参加で同じ position を採番しないよう、ユーザー単位の
  // アドバイザリロック（トランザクション内）で採番を直列化する。
  // なお、採番と実際の挿入の間にはわずかな隙間が残るため、表示側は
  // 既に (position, joinedAt) の2キーで並べており、万一重なっても
  // 表示順は安定する。
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${userId}))`;
    const maxPos = await tx.serverMember.aggregate({
      where: { userId, folderId },
      _max: { position: true },
    });
    return (maxPos._max.position ?? -1) + 1;
  });
}
