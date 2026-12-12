-- 2026-12-12 連続スイープ 1941 #15: 予約編集と公開ワーカーの競合検出用に
-- ScheduledPost.updatedAt を追加する。ワーカーは読んだ版 (updatedAt) と
-- 一致する行だけを claim 削除して公開し、編集が入っていたら次回に回す。
-- 既存行は DEFAULT CURRENT_TIMESTAMP で埋める。以後の更新は Prisma の
-- @updatedAt (PATCH は明示的にも進める) が担う。
-- 適用方法: `npx prisma migrate deploy` (Render のデプロイ時)。
-- コード側は同バッチで一緒に送ること (updatedAt を読むため)。

-- AlterTable
ALTER TABLE "ScheduledPost" ADD COLUMN "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
