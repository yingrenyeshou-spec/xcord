-- AlterTable
ALTER TABLE "Post" ADD COLUMN "isSensitive" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "User" ADD COLUMN "sensitiveVisibility" TEXT NOT NULL DEFAULT 'blur';
