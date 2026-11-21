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
    const res = await prisma.post.deleteMany({ where: { deletedAt: { lt: cutoff } } });
    console.log(`[purgeTrashedPosts] purged ${res.count} posts older than ${cutoff.toISOString()}`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e) => {
  console.error("[purgeTrashedPosts] failed", e);
  process.exit(1);
});
