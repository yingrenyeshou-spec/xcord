-- グループDMのアイコン画像(iconUrl)は 20260716140000_add_categories_bans_groupdm_editing_prefs_sessions
-- で既に追加済みだったため、ここで再度 ADD COLUMN すると
-- "column \"iconUrl\" of relation \"GroupConversation\" already exists" で
-- 新規デプロイ(migrate deploy を最初から流すケース)が必ず失敗していた。
-- IF NOT EXISTS にして、既存DB・新規DBの両方で安全に適用できるようにする。
ALTER TABLE "GroupConversation" ADD COLUMN IF NOT EXISTS "iconUrl" TEXT;
-- オーナーが「メンバー招待を管理人限定にするか」を切り替えられる onlyAdminsInvite を追加
ALTER TABLE "GroupConversation" ADD COLUMN IF NOT EXISTS "onlyAdminsInvite" BOOLEAN NOT NULL DEFAULT false;
