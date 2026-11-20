-- ホットパスのインデックス追加 (全て IF NOT EXISTS で冪等)。
-- PostgreSQL は外部キー列に自動でインデックスを作らない。フィードの全カードが
-- _count(replies / reposts / likes) と「この投稿への〜」を postId / parentId 起点で引くため、
-- 無いと投稿数に比例して遅くなる。名前は Prisma の既定 (<Model>_<col>_idx) に合わせてあり、
-- schema.prisma の @@index と一致する (ドリフトしない)。
CREATE INDEX IF NOT EXISTS "Post_parentId_idx" ON "Post"("parentId");
CREATE INDEX IF NOT EXISTS "Post_quotePostId_idx" ON "Post"("quotePostId");
CREATE INDEX IF NOT EXISTS "Like_postId_idx" ON "Like"("postId");
CREATE INDEX IF NOT EXISTS "Repost_postId_idx" ON "Repost"("postId");
CREATE INDEX IF NOT EXISTS "PostReaction_postId_idx" ON "PostReaction"("postId");
CREATE INDEX IF NOT EXISTS "PollVote_optionId_idx" ON "PollVote"("optionId");
CREATE INDEX IF NOT EXISTS "Block_blockedId_idx" ON "Block"("blockedId");
CREATE INDEX IF NOT EXISTS "Mute_mutedId_idx" ON "Mute"("mutedId");
CREATE INDEX IF NOT EXISTS "Bookmark_postId_idx" ON "Bookmark"("postId");
