-- 2026-12-10 Team A (日次 #1・#12): サイト単位の監査ログを許すため
-- AuditLog.serverId を nullable にする (管理系の操作はサーバーに属さない)。
-- SiteUpdateNote に postingAt (公開処理中の確保マーカー) を追加する。
-- DB が無い環境のため手書き (prisma migrate diff の出力相当)。
-- 20261209140000_wiki と同じ流儀。

-- AlterTable
ALTER TABLE "AuditLog" ALTER COLUMN "serverId" DROP NOT NULL;

-- AlterTable
ALTER TABLE "SiteUpdateNote" ADD COLUMN "postingAt" TIMESTAMP(3);
