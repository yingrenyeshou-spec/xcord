-- Add missing columns to ServerMember
ALTER TABLE "ServerMember" ADD COLUMN "nickname" TEXT;

-- Add missing columns to PostDraft
ALTER TABLE "PostDraft" ADD COLUMN "parentId" TEXT;

-- Add missing columns to Server
ALTER TABLE "Server" ADD COLUMN "accentColor" TEXT;
