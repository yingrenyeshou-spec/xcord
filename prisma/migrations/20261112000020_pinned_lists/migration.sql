-- AlterTable
ALTER TABLE "User" ADD COLUMN "pinnedListIds" TEXT[] DEFAULT ARRAY[]::TEXT[];
