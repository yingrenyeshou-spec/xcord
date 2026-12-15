import { prisma } from "./prisma";

// 2026-11-24 0541 #5: ユーザーの pinnedGroupIds から指定グループを除去する。
// User.pinnedGroupIds は String[] のため Prisma の配列要素削除は使えず、
// 読み→フィルタ→書き戻しで掃除する (pin ルートと同じ方式)。
// 2026-12-15 連続スイープ 0541 #12: ピン切替 (pin/route.ts) と同じ
// ユーザー単位 advisory lock (group-pin:<userId>) の Tx 内で
// 読み直し→書き戻しを行い、切替と並走したときの lost update
// (掃除側の古い配列で切替結果を上書き) を防ぐ。
export async function removePinnedGroupId(userId: string, groupId: string): Promise<void> {
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"group-pin:" + userId}))`;
    const me = await tx.user.findUnique({ where: { id: userId }, select: { pinnedGroupIds: true } });
    if (!me || !me.pinnedGroupIds.includes(groupId)) return;
    await tx.user.update({
      where: { id: userId },
      data: { pinnedGroupIds: me.pinnedGroupIds.filter((id) => id !== groupId) },
    });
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
    // #12: 保持者ごとに同じ lock の Tx 内で読み直してから除去する
    // (一覧取得時の古い配列で書き戻さない)。
    await removePinnedGroupId(holder.id, groupId).catch(() => {});
  }
}
