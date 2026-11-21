-- 2026-11-21 投稿のゴミ箱 (ソフトデリート)。
-- 削除は Post を消さず deletedAt を付ける。復元は deletedAt を null に戻すだけ
-- (公開範囲・返信・引用はそのまま残る)。30日経ったものは完全削除する
-- (POST /api/internal/trash-purge + scripts/purgeTrashedPosts.js)。
-- 既存行は全て deletedAt = NULL (ゴミ箱に入っていない) のまま。
ALTER TABLE "Post" ADD COLUMN "deletedAt" TIMESTAMP(3);

CREATE INDEX "Post_authorId_deletedAt_idx" ON "Post"("authorId", "deletedAt");
CREATE INDEX "Post_deletedAt_idx" ON "Post"("deletedAt");
