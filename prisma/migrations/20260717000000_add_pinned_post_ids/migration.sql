-- AlterTable: プロフィールでピン留めした投稿のID一覧
ALTER TABLE "User" ADD COLUMN "pinnedPostIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
