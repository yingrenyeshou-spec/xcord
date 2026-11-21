// 投稿のゴミ箱まわりの共通定数・処理 (2026-11-21)。
// 保持期間は 30日。削除 (ゴミ箱行き) から 30日経った投稿は完全削除される。
// 完全削除は POST /api/internal/trash-purge (内部 API) と
// scripts/purgeTrashedPosts.js が行う。どちらもこの定数を使うこと。
export const TRASH_RETENTION_DAYS = 30;

export function trashPurgeCutoff(now: Date = new Date()): Date {
  return new Date(now.getTime() - TRASH_RETENTION_DAYS * 24 * 60 * 60 * 1000);
}

// 保持期間を過ぎたゴミ箱投稿を完全削除する。戻り値は削除件数。
// Post の onDelete: Cascade により、返信・いいね・リポスト・
// ブックマーク・通知なども一緒に消える。
export async function purgeTrashedPosts(
  client: { post: { deleteMany: (args: any) => Promise<{ count: number }> } },
  now: Date = new Date()
): Promise<number> {
  const res = await client.post.deleteMany({ where: { deletedAt: { lt: trashPurgeCutoff(now) } } });
  return res.count;
}
