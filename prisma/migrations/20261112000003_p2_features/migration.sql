-- P2 features (2026-11-12): recommended-feed "not interested" (FeedHide),
-- user lists, story highlights, server folders + member position,
-- AiUsageEvent.userId + per-user AI limits in AiSetting.
-- Idempotent (IF NOT EXISTS) like the previous P0/P1/game migrations.
-- Existing rows: AiUsageEvent.userId stays NULL (cannot be backfilled —
-- old events were recorded without a user). ServerMember.position defaults
-- to 0 for all existing rows (rail order falls back to joinedAt).

ALTER TABLE "AiUsageEvent" ADD COLUMN IF NOT EXISTS "userId" TEXT;
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'AiUsageEvent_userId_fkey'
  ) THEN
    ALTER TABLE "AiUsageEvent"
      ADD CONSTRAINT "AiUsageEvent_userId_fkey"
      FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS "AiUsageEvent_userId_createdAt_idx" ON "AiUsageEvent"("userId", "createdAt");

ALTER TABLE "AiSetting" ADD COLUMN IF NOT EXISTS "userDailyLimit" INTEGER NOT NULL DEFAULT 50;
ALTER TABLE "AiSetting" ADD COLUMN IF NOT EXISTS "userMonthlyLimit" INTEGER NOT NULL DEFAULT 500;

ALTER TABLE "ServerMember" ADD COLUMN IF NOT EXISTS "position" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "ServerMember" ADD COLUMN IF NOT EXISTS "folderId" TEXT;
CREATE INDEX IF NOT EXISTS "ServerMember_userId_position_idx" ON "ServerMember"("userId", "position");

CREATE TABLE IF NOT EXISTS "ServerFolder" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ServerFolder_pkey" PRIMARY KEY ("id")
);
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'ServerFolder_userId_fkey'
  ) THEN
    ALTER TABLE "ServerFolder"
      ADD CONSTRAINT "ServerFolder_userId_fkey"
      FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS "ServerFolder_userId_name_key" ON "ServerFolder"("userId", "name");
CREATE INDEX IF NOT EXISTS "ServerFolder_userId_createdAt_idx" ON "ServerFolder"("userId", "createdAt");
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'ServerMember_folderId_fkey'
  ) THEN
    ALTER TABLE "ServerMember"
      ADD CONSTRAINT "ServerMember_folderId_fkey"
      FOREIGN KEY ("folderId") REFERENCES "ServerFolder"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS "FeedHide" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "authorId" TEXT,
  "postId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "FeedHide_pkey" PRIMARY KEY ("id")
);
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'FeedHide_userId_fkey'
  ) THEN
    ALTER TABLE "FeedHide"
      ADD CONSTRAINT "FeedHide_userId_fkey"
      FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS "FeedHide_userId_authorId_key" ON "FeedHide"("userId", "authorId");
CREATE UNIQUE INDEX IF NOT EXISTS "FeedHide_userId_postId_key" ON "FeedHide"("userId", "postId");
CREATE INDEX IF NOT EXISTS "FeedHide_userId_createdAt_idx" ON "FeedHide"("userId", "createdAt");

CREATE TABLE IF NOT EXISTS "UserList" (
  "id" TEXT NOT NULL,
  "ownerId" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "description" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "UserList_pkey" PRIMARY KEY ("id")
);
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'UserList_ownerId_fkey'
  ) THEN
    ALTER TABLE "UserList"
      ADD CONSTRAINT "UserList_ownerId_fkey"
      FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS "UserList_ownerId_createdAt_idx" ON "UserList"("ownerId", "createdAt");

CREATE TABLE IF NOT EXISTS "UserListMember" (
  "id" TEXT NOT NULL,
  "listId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "addedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "UserListMember_pkey" PRIMARY KEY ("id")
);
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'UserListMember_listId_fkey'
  ) THEN
    ALTER TABLE "UserListMember"
      ADD CONSTRAINT "UserListMember_listId_fkey"
      FOREIGN KEY ("listId") REFERENCES "UserList"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'UserListMember_userId_fkey'
  ) THEN
    ALTER TABLE "UserListMember"
      ADD CONSTRAINT "UserListMember_userId_fkey"
      FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS "UserListMember_listId_userId_key" ON "UserListMember"("listId", "userId");
CREATE INDEX IF NOT EXISTS "UserListMember_listId_addedAt_idx" ON "UserListMember"("listId", "addedAt");

CREATE TABLE IF NOT EXISTS "StoryHighlight" (
  "id" TEXT NOT NULL,
  "ownerId" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "coverStoryId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "StoryHighlight_pkey" PRIMARY KEY ("id")
);
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'StoryHighlight_ownerId_fkey'
  ) THEN
    ALTER TABLE "StoryHighlight"
      ADD CONSTRAINT "StoryHighlight_ownerId_fkey"
      FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS "StoryHighlight_ownerId_createdAt_idx" ON "StoryHighlight"("ownerId", "createdAt");

CREATE TABLE IF NOT EXISTS "StoryHighlightItem" (
  "id" TEXT NOT NULL,
  "highlightId" TEXT NOT NULL,
  "storyId" TEXT NOT NULL,
  "addedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "StoryHighlightItem_pkey" PRIMARY KEY ("id")
);
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'StoryHighlightItem_highlightId_fkey'
  ) THEN
    ALTER TABLE "StoryHighlightItem"
      ADD CONSTRAINT "StoryHighlightItem_highlightId_fkey"
      FOREIGN KEY ("highlightId") REFERENCES "StoryHighlight"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'StoryHighlightItem_storyId_fkey'
  ) THEN
    ALTER TABLE "StoryHighlightItem"
      ADD CONSTRAINT "StoryHighlightItem_storyId_fkey"
      FOREIGN KEY ("storyId") REFERENCES "Story"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS "StoryHighlightItem_highlightId_storyId_key" ON "StoryHighlightItem"("highlightId", "storyId");
CREATE INDEX IF NOT EXISTS "StoryHighlightItem_highlightId_addedAt_idx" ON "StoryHighlightItem"("highlightId", "addedAt");
