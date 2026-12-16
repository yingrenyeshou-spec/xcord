-- 2026-12-16 連続スイープ 0541 #24 (+#3): 消えるメッセージ掃除と
-- DM/グループリアクションの messageId 検索用インデックス。
CREATE INDEX IF NOT EXISTS "DirectMessage_expiresAt_idx" ON "DirectMessage"("expiresAt");
CREATE INDEX IF NOT EXISTS "DMReaction_messageId_idx" ON "DMReaction"("messageId");
CREATE INDEX IF NOT EXISTS "GroupMessageReaction_messageId_idx" ON "GroupMessageReaction"("messageId");
