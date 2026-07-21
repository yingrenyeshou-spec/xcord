-- グループDM: 作成者以外にも副管理人を置けるように isAdmin を追加し、
-- グループごとに通知(すべて/メンションのみ/オフ)を切り替えられるよう notifyLevel を追加
ALTER TABLE "GroupMember" ADD COLUMN "isAdmin" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "GroupMember" ADD COLUMN "notifyLevel" TEXT NOT NULL DEFAULT 'all';

-- 既存グループでは作成者(オーナー)を管理人として扱う
UPDATE "GroupMember" gm
SET "isAdmin" = true
FROM "GroupConversation" gc
WHERE gm."conversationId" = gc.id AND gm."userId" = gc."creatorId";
