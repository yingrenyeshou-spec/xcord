-- AlterTable
ALTER TABLE "UserList" ADD COLUMN "isPublic" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "UserList" ADD COLUMN "bannerUrl" TEXT;
