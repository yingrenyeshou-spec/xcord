// 投稿のゴミ箱まわりの共通定数・処理 (2026-11-21)。
// 保持期間は 30日。削除 (ゴミ箱行き) から 30日経った投稿は完全削除される。
// 完全削除は POST /api/internal/trash-purge (内部 API) と
// scripts/purgeTrashedPosts.js が行う。どちらもこの定数を使うこと。
import { pushPostCounts } from "./realtimeNotify";

export const TRASH_RETENTION_DAYS = 30;

export function trashPurgeCutoff(now: Date = new Date()): Date {
  return new Date(now.getTime() - TRASH_RETENTION_DAYS * 24 * 60 * 60 * 1000);
}

// 保持期間を過ぎたゴミ箱投稿を完全削除する。戻り値は削除件数。
// 2026-12-13 連続スイープ 1941 #30: Post の onDelete: Cascade で
// 他人の未削除返信まで復元不能に消えていたため、削除前に直接の返信を
// パージ対象でない最寄りの祖先 (無ければトップレベル) へ付け替える。
// 返信の visibility は作成時に親以下へクランプ済みのため公開範囲は
// 広がらない。対象行はトランザクション内でロックしてから付け替え・
// 削除する (途中で復元された投稿の返信だけ付け替えてしまう競合を防ぐ)。
// 引用だった投稿の引用先へは最新の件数も配信する。
export async function purgeTrashedPosts(client: any, now: Date = new Date()): Promise<number> {
  const cutoff = trashPurgeCutoff(now);
  const { count, targets, quoteTargetIds } = await client.$transaction(async (tx: any) => {
    // 対象行のロック (値の変わらない更新で FOR UPDATE 相当にする)。
    await tx.post.updateMany({
      where: { deletedAt: { lt: cutoff } },
      data: { viewCount: { increment: 0 } },
    });
    const targets = await tx.post.findMany({
      where: { deletedAt: { lt: cutoff } },
      select: { id: true, authorId: true, parentId: true, quotePostId: true },
    });
    if (targets.length === 0) return { count: 0, targets, quoteTargetIds: [] as string[] };
    const targetIds = new Set<string>(targets.map((t: any) => t.id));
    const parentById = new Map<string, string | null>(targets.map((t: any) => [t.id, t.parentId]));
    // パージ対象でない最寄りの祖先を返す (対象が連なっている場合は遡る)。
    const resolveAncestor = (start: string | null): string | null => {
      let cur = start;
      const seen = new Set<string>();
      while (cur && targetIds.has(cur) && !seen.has(cur)) {
        seen.add(cur);
        cur = parentById.get(cur) ?? null;
      }
      return cur && !seen.has(cur) ? cur : null;
    };
    for (const t of targets) {
      await tx.post.updateMany({
        where: { parentId: t.id, id: { notIn: [...targetIds] } },
        data: { parentId: resolveAncestor(t.parentId), pinnedReplyAt: null },
      });
    }
    const res = await tx.post.deleteMany({
      where: { id: { in: [...targetIds] }, deletedAt: { lt: cutoff } },
    });
    const quoteTargetIds = [
      ...new Set<string>(
        targets
          .map((t: any) => t.quotePostId)
          .filter((id: any): id is string => !!id && !targetIds.has(id))
      ),
    ];
    return { count: res.count, targets, quoteTargetIds };
  });
  // 2026-12-10 日次 #3: 完全削除する投稿がピン留めに残っていると
  // 上限5件のカウントに残り続ける。削除後に作者の pinnedPostIds から
  // array_remove で外す（ゴミ箱化時点で既に外れているはずだが、
  // 古いゴミ箱投稿への保険）。
  for (const t of targets) {
    await client.$executeRaw`UPDATE "User" SET "pinnedPostIds" = array_remove("pinnedPostIds", ${t.id}) WHERE id = ${t.authorId}`.catch(() => {});
  }
  // 引用件数のライブ再配信 (数え方はゴミ箱化 DELETE と同じ _count 基準)。
  for (const targetId of quoteTargetIds) {
    try {
      const [likes, reposts, liveQuotes, deletedQuotes] = await Promise.all([
        client.postReaction.count({ where: { postId: targetId, emoji: "\u2764\ufe0f" } }),
        client.repost.count({ where: { postId: targetId } }),
        client.post.count({ where: { quotePostId: targetId } }),
        client.post.count({ where: { quotePostId: targetId, deletedAt: { not: null } } }),
      ]);
      pushPostCounts(targetId, likes, reposts, liveQuotes + deletedQuotes);
    } catch (err) {
      console.error("[postTrash.purge quote counts] failed", err);
    }
  }
  return count;
}
