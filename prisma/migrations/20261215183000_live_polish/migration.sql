-- ライブ詳細設定（カテゴリ/サムネイル/タグ/コメント可否/字幕既定/いいね）
ALTER TABLE "LiveStream" ADD COLUMN IF NOT EXISTS "category" VARCHAR(30) NOT NULL DEFAULT '雑談';
ALTER TABLE "LiveStream" ADD COLUMN IF NOT EXISTS "thumbnailUrl" TEXT;
ALTER TABLE "LiveStream" ADD COLUMN IF NOT EXISTS "tags" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "LiveStream" ADD COLUMN IF NOT EXISTS "chatEnabled" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "LiveStream" ADD COLUMN IF NOT EXISTS "captionsDefault" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "LiveStream" ADD COLUMN IF NOT EXISTS "likeCount" INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS "LiveStreamLike" (
    "id" TEXT NOT NULL,
    "streamId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "LiveStreamLike_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "LiveStreamLike_streamId_userId_key" ON "LiveStreamLike"("streamId", "userId");
CREATE INDEX IF NOT EXISTS "LiveStreamLike_userId_createdAt_idx" ON "LiveStreamLike"("userId", "createdAt");
DO $$ BEGIN
  ALTER TABLE "LiveStreamLike" ADD CONSTRAINT "LiveStreamLike_streamId_fkey"
    FOREIGN KEY ("streamId") REFERENCES "LiveStream"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "LiveStreamLike" ADD CONSTRAINT "LiveStreamLike_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
