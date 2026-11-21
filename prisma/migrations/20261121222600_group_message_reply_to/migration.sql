-- 2026-11-21 グループメッセージの返信引用 (replyTo) リレーション欠落の修正 (P0)。
-- src/app/api/groups/[id]/messages/route.ts の replyInclude() が replyTo を include するが、
-- schema.prisma の GroupMessage には replyToId スカラーしかなく replyTo リレーションが無かったため、
-- Prisma が "Unknown field 'replyTo' for include statement on model 'GroupMessage'" で 500 になっていた。
-- GET (通常取得・around 両方) と POST の全てがこの include を使うため、グループメッセージの
-- 読み込みも送信も全て 500 だった。1:1 DM (DirectMessage) とチャンネル (ChannelMessage) には
-- 同じ自己リレーションがあり、GroupMessage だけ欠落していた。
-- 本修正の本体は schema.prisma への自己リレーション追加 (クライアント側の検証エラーが原因)。
-- DB 側の外部キー "GroupMessage_replyToId_fkey" は 2026-07-17 のマイグレーション
-- (20260717030000_add_reply_and_hidden_presence) ですでに存在するため、ここでは IF NOT EXISTS で
-- 存在しない場合にだけ追加する (二重適用で失敗しないため)。既存行に削除済みメッセージを指す
-- 孤立した replyToId があった場合に備え、制約追加の前に NULL 化する。
UPDATE "GroupMessage" SET "replyToId" = NULL WHERE "replyToId" IS NOT NULL AND "replyToId" NOT IN (SELECT "id" FROM "GroupMessage");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'GroupMessage_replyToId_fkey'
  ) THEN
    ALTER TABLE "GroupMessage" ADD CONSTRAINT "GroupMessage_replyToId_fkey" FOREIGN KEY ("replyToId") REFERENCES "GroupMessage"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;
