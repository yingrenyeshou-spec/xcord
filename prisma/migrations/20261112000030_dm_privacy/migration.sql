-- AlterTable
ALTER TABLE "DirectMessage" ADD COLUMN "expiresAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "GroupMessage" ADD COLUMN "expiresAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "DMNotifySetting" ADD COLUMN "disappearSeconds" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "DMNotifySetting" ADD COLUMN "screenshotProtection" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "GroupMember" ADD COLUMN "disappearSeconds" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "GroupMember" ADD COLUMN "screenshotProtection" BOOLEAN NOT NULL DEFAULT false;
