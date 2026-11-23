import { prisma } from "./prisma";

// 2026-11-24 0541 #5: ユーザーの pinnedGroupIds から指定グループを除去する。
// User.pinnedGroupIds は String[] のため Prisma の配列要素削除は使えず、
// 読み→フィルタ→書き戻しで掃除する (pin ルートと同じ方式)。
// ピン留めのトグルと同時に走ると書き戻しが競合しうるが、結果は
// 「ピンが外れる／残る」のどちらかで、壊れた ID が残ることはない。
export async function removePinnedGroupId(userId: string, groupId: string): Promise<void> {
  const me = await prisma.user.findUnique({ where: { id: userId }, select: { pinnedGroupIds: true } });
  if (!me || !me.pinnedGroupIds.includes(groupId)) return;
  await prisma.user.update({
    where: { id: userId },
    data: { pinnedGroupIds: me.pinnedGroupIds.filter((id) => id !== groupId) },
  });
}

// グループ自体が削除されたとき、全員の pinnedGroupIds から当該 ID を除去する。
// (最後の1人が退出してグループが消えた場合の掃除用)
export async function removePinnedGroupIdForAll(groupId: string): Promise<void> {
  const holders = await prisma.user.findMany({
    where: { pinnedGroupIds: { has: groupId } },
    select: { id: true, pinnedGroupIds: true },
  });
  for (const holder of holders) {
    await prisma.user
      .update({
        where: { id: holder.id },
        data: { pinnedGroupIds: holder.pinnedGroupIds.filter((id) => id !== groupId) },
      })
      .catch(() => {});
  }
}
