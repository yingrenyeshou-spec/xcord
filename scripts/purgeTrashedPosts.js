// 保持期間 (30日) を過ぎたゴミ箱投稿を完全削除する (2026-11-21)。
// 使い方: DATABASE_URL=... node scripts/purgeTrashedPosts.js
// サーバーが起動していなくても直接 DB に繋いで消せる。
// 定期実行は Render の cron か、サーバーの内部 API
// (POST /api/internal/trash-purge) 経由で行う。
// 保持期間は src/lib/postTrash.ts の TRASH_RETENTION_DAYS と同じ 30日。
const { PrismaClient } = require("@prisma/client");

const TRASH_RETENTION_DAYS = 30;

async function main() {
  const prisma = new PrismaClient();
  try {
    const cutoff = new Date(Date.now() - TRASH_RETENTION_DAYS * 24 * 60 * 60 * 1000);
    // 2026-12-13 連続スイープ 1941 #30: src/lib/postTrash.ts と同型。
    // 対象行をロックし、直接の返信をパージ対象でない最寄りの祖先
    // (無ければトップレベル) へ付け替えてから削除する (Cascade で
    // 他人の未削除返信まで消えるのを防ぐ)。
    const { targets, res } = await prisma.$transaction(async (tx) => {
      await tx.post.updateMany({
        where: { deletedAt: { lt: cutoff } },
        data: { viewCount: { increment: 0 } },
      });
      const targets = await tx.post.findMany({
        where: { deletedAt: { lt: cutoff } },
        select: { id: true, authorId: true, parentId: true },
      });
      const targetIds = new Set(targets.map((t) => t.id));
      const parentById = new Map(targets.map((t) => [t.id, t.parentId]));
      const resolveAncestor = (start) => {
        let cur = start;
        const seen = new Set();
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
      return { targets, res };
    });
    // 2026-12-10 日次 #3: 完全削除する投稿がピン留めに残っていると
    // 上限5件のカウントに残り続ける。削除後に作者の pinnedPostIds から
    // 外す（src/lib/postTrash.ts と同型）。
    for (const t of targets) {
      await prisma.$executeRaw`UPDATE "User" SET "pinnedPostIds" = array_remove("pinnedPostIds", ${t.id}) WHERE id = ${t.authorId}`.catch(() => {});
    }
    console.log(`[purgeTrashedPosts] purged ${res.count} posts older than ${cutoff.toISOString()}`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e) => {
  console.error("[purgeTrashedPosts] failed", e);
  process.exit(1);
});
