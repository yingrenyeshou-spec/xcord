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
  client: {
    post: {
      findMany: (args: any) => Promise<Array<{ id: string; authorId: string }>>;
      deleteMany: (args: any) => Promise<{ count: number }>;
    };
    $executeRaw: (strings: TemplateStringsArray, ...values: any[]) => Promise<unknown>;
  },
  now: Date = new Date()
): Promise<number> {
  // 2026-12-10 日次 #3: 完全削除する投稿がピン留めに残っていると
  // 上限5件のカウントに残り続ける。削除前に対象の id・作者を読み、
  // 削除後に作者の pinnedPostIds から array_remove で外す
  // （ゴミ箱化時点で既に外れているはずだが、古いゴミ箱投稿への保険）。
  const targets = await client.post.findMany({
    where: { deletedAt: { lt: trashPurgeCutoff(now) } },
    select: { id: true, authorId: true },
  });
  const res = await client.post.deleteMany({ where: { deletedAt: { lt: trashPurgeCutoff(now) } } });
  for (const t of targets) {
    await client.$executeRaw`UPDATE "User" SET "pinnedPostIds" = array_remove("pinnedPostIds", ${t.id}) WHERE id = ${t.authorId}`.catch(() => {});
  }
  return res.count;
}
