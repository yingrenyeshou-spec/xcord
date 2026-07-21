-- グループDMにアイコン画像(iconUrl)を追加し、
-- オーナーが「メンバー招待を管理人限定にするか」を切り替えられる onlyAdminsInvite を追加
ALTER TABLE "GroupConversation" ADD COLUMN "iconUrl" TEXT;
ALTER TABLE "GroupConversation" ADD COLUMN "onlyAdminsInvite" BOOLEAN NOT NULL DEFAULT false;
