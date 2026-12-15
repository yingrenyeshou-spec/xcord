-- 2026-12-15 連続スイープ 0341 API側 #1/#4/#6:
-- 1. Post.version: 公開範囲・返信制限・センシティブだけの編集でも進む
--    編集競合検出用の版 (editedAt は内容変更時しか進まない)。
-- 2. Post.clientRequestId / ScheduledPost.clientRequestId: 作成の冪等キー。
--    応答喪失時の再送で二重投稿・二重予約にならないよう
--    (authorId, clientRequestId) を一意にする。NULL 同士は競合しないため
--    キー無しの旧クライアント・既存行はそのまま通る。
-- 3. PostTranslation.sourceHash / PostAiSummary.sourceHash: 生成元本文の
--    ハッシュ。生成中に編集された旧本文のキャッシュ復活を防ぐ照合用。
-- 適用方法: `npx prisma migrate deploy` (Render のデプロイ時、start で実行)。
-- コードはこの migration とセットで出すこと (列が無いと Prisma が失敗する)。

ALTER TABLE "Post" ADD COLUMN IF NOT EXISTS "version" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Post" ADD COLUMN IF NOT EXISTS "clientRequestId" TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS "Post_authorId_clientRequestId_key"
    ON "Post"("authorId", "clientRequestId");

ALTER TABLE "ScheduledPost" ADD COLUMN IF NOT EXISTS "clientRequestId" TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS "ScheduledPost_authorId_clientRequestId_key"
    ON "ScheduledPost"("authorId", "clientRequestId");

ALTER TABLE "PostTranslation" ADD COLUMN IF NOT EXISTS "sourceHash" TEXT;
ALTER TABLE "PostAiSummary" ADD COLUMN IF NOT EXISTS "sourceHash" TEXT;
