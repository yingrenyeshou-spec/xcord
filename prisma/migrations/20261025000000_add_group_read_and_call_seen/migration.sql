-- グループDMの未読管理と、不在着信の「確認済み」管理。繰り返し実行しても安全。
ALTER TABLE "GroupMember" ADD COLUMN IF NOT EXISTS "lastReadAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "DMCallLog" ADD COLUMN IF NOT EXISTS "calleeSeenAt" TIMESTAMP(3);
-- 既存の不在着信は確認済み扱いにして、デプロイ直後に過去分が一斉に未読表示されないようにする
UPDATE "DMCallLog" SET "calleeSeenAt" = CURRENT_TIMESTAMP WHERE "calleeSeenAt" IS NULL;
CREATE INDEX IF NOT EXISTS "DirectMessage_receiverId_read_idx" ON "DirectMessage"("receiverId", "read");
