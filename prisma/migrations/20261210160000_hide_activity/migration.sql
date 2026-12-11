-- 2026-12-10 連続スイープ 1541 #1: 「アクティビティを公開しない」を
-- アカウント全体に効かせるため User.hideActivity を追加する
-- (hideOnlineStatus と同じ形。既定は公開 = false)。
-- 適用方法: `npx prisma migrate deploy` (Render のデプロイ時) または
-- `npx prisma migrate dev` (ローカル)。コード側は同バッチで一緒に送ること。

-- AlterTable
ALTER TABLE "User" ADD COLUMN "hideActivity" BOOLEAN NOT NULL DEFAULT false;
