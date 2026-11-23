-- 2026-11-24 0541 #8: グループ作成の重複排除レース対策。
-- GroupConversation.memberHash (メンバー集合の SHA-256) に一意制約を付ける。
-- 同時 POST で両方が「既存なし」を読んでも、2件目の INSERT が P2002 で
-- 弾かれ、API 側で既存返却に読み替える。既存行は memberHash=NULL のまま
-- (PostgreSQL の一意制約は NULL 同士を衝突させない)。逐次リクエスト向けの
-- メンバー集合の完全一致検索 (src/app/api/groups/route.ts) が既存行を
-- 引き続き拾うため、既存グループの重複作成は起きない。
-- デプロイ時適用 (migrate deploy)。ローカルでは prisma generate まで実施。
ALTER TABLE "GroupConversation" ADD COLUMN "memberHash" TEXT;
CREATE UNIQUE INDEX "GroupConversation_memberHash_key" ON "GroupConversation"("memberHash");
