-- 在席状況(オンライン/退席中/取り込み中)とカスタムステータス、サーバーバナーを追加
ALTER TABLE "User" ADD COLUMN "status" TEXT NOT NULL DEFAULT 'online';
ALTER TABLE "User" ADD COLUMN "customStatus" TEXT;

ALTER TABLE "Server" ADD COLUMN "bannerUrl" TEXT;
