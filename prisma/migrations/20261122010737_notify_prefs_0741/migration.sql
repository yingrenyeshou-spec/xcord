-- AlterTable
ALTER TABLE "User" ADD COLUMN     "notifyFollowRequests" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "notifyGroups" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "notifyPosts" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "notifyQuotes" BOOLEAN NOT NULL DEFAULT true;
