-- Add missing updatedAt column to FriendRequest
ALTER TABLE "FriendRequest" ADD COLUMN "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
