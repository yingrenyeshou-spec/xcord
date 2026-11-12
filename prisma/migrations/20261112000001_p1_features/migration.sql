-- P1 (P1-2 / P1-9 / P1-13)。すべて IF NOT EXISTS / ADD COLUMN IF NOT EXISTS で繰り返し実行しても安全な形。
-- 既存データのバックフィル: 新カラムはすべて既定値付き (viewCount=0, folder='default') か NULL (editedAt, attachmentMeta, Story.meta)。
-- 動画メタデータの既存分は不明のため NULL のまま (duration/解像度は過去のアップロードからは復元しない)。

-- P1-9: 投稿の編集済みフラグ、P1-13: 閲覧数
ALTER TABLE "Post" ADD COLUMN IF NOT EXISTS "editedAt" TIMESTAMP(3);
ALTER TABLE "Post" ADD COLUMN IF NOT EXISTS "viewCount" INTEGER NOT NULL DEFAULT 0;

-- P1-2: 投稿の添付メタデータ (JSON: [{url, kind, mime, sizeBytes, durationSec, width, height, posterUrl}])
ALTER TABLE "Post" ADD COLUMN IF NOT EXISTS "attachmentMeta" JSONB;

-- P1-2: ストーリーの動画メタデータ (JSON: {durationSec, width, height, mime, sizeBytes})
ALTER TABLE "Story" ADD COLUMN IF NOT EXISTS "meta" JSONB;

-- P1-13: ブックマークのフォルダ/コレクション
ALTER TABLE "Bookmark" ADD COLUMN IF NOT EXISTS "folder" TEXT NOT NULL DEFAULT 'default';
CREATE INDEX IF NOT EXISTS "Bookmark_userId_folder_idx" ON "Bookmark"("userId", "folder");
