-- AlterTable
ALTER TABLE "Server" ADD COLUMN "verificationLevel" TEXT NOT NULL DEFAULT 'none';
ALTER TABLE "Server" ADD COLUMN "blockedWords" TEXT[] DEFAULT ARRAY[]::TEXT[];
