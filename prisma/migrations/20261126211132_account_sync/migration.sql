-- 2026-11-26 アカウント同期 (Team A)。
-- - User.progressMigratedAt: 初回取り込み済みフラグ (Team B の accountSyncServer.ts が
--   生 SQL で参照。カラム着地でそのまま有効になる)。
-- - GameProgress.createdAt + User リレーション (FK, onDelete: Cascade)。
-- - GameProgress の `game` フィールド名は変更しない (共通契約の gameKey は
--   API パラメータ名。Team B 実装が既に Prisma フィールド `game` を使用)。
-- - PostDraft は既存モデルを流用するため変更なし (userId に @unique を付けると
--   既存 /api/drafts の「手動30件+自動1件/ユーザー」が壊れる)。
-- 注意: このリポジトリには本件と無関係の既存ドリフトがある
-- (prisma migrate diff で約40件の差分が出る: インデックス・既定値・
-- PostDraft.replyToId / SupportTicket.newPassword 等)。
-- 本マイグレーションには今回の3変更だけを含め、ドリフト分は含めない。
ALTER TABLE "GameProgress" ADD COLUMN "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

ALTER TABLE "User" ADD COLUMN "progressMigratedAt" TIMESTAMP(3);

ALTER TABLE "GameProgress" ADD CONSTRAINT "GameProgress_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
