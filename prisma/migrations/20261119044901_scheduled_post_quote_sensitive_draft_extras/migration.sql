-- 予約投稿の引用・センシティブ指定の欠落 (2026-11-19 03:41 連続スイープ D1) と
-- スレッド追加分 (extras) の下書き欠落 (同 D4) の対応。
-- ScheduledPost に quotePostId・isSensitive、PostDraft に extrasDraft を追加する。
-- 既存行は既定値 (NULL / false / NULL) になるため、追加のみの安全なマイグレーション。
-- quotePostId は PostDraft.quotePostId と同じく外部キーなし (存在検証は API 側)。

ALTER TABLE "ScheduledPost" ADD COLUMN IF NOT EXISTS "quotePostId" TEXT;
ALTER TABLE "ScheduledPost" ADD COLUMN IF NOT EXISTS "isSensitive" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "PostDraft" ADD COLUMN IF NOT EXISTS "extrasDraft" JSONB;
