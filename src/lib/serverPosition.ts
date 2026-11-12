import { prisma } from "./prisma";

// サーバーレールの並び順はフォルダごとのもの (未分類も1グループ)。
// position は「そのフォルダ内での 0, 1, 2, ...」で、全体通しの番号ではない。
// 全体通しにすると、フォルダをまたいだ入れ替えが表示に反映されず
// 「↑↓を押しても順番が変わらない」ように見える。
export async function nextServerPosition(userId: string, folderId: string | null): Promise<number> {
  const maxPos = await prisma.serverMember.aggregate({
    where: { userId, folderId },
    _max: { position: true },
  });
  return (maxPos._max.position ?? -1) + 1;
}
