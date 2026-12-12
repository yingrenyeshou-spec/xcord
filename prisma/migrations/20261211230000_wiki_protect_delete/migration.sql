-- 2026-12-11 Wiki 改善第1波: WikiPage に保護フラグと論理削除を追加。
-- isProtected: 管理者のみ編集可にする保護フラグ。
-- deletedAt: 論理削除 (NULL = 有効)。revision は残す。
-- DB が無い環境のため手書き (prisma migrate diff の出力相当)。
-- AlterTable
ALTER TABLE "WikiPage" ADD COLUMN "isProtected" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "WikiPage" ADD COLUMN "deletedAt" TIMESTAMP(3);
