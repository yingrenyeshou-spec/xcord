-- ストーリー機能 と ノート機能 (Instagram風、2026-07 追加)

-- ストーリー本体 (24時間で失効)
CREATE TABLE "Story" (
    "id"         TEXT NOT NULL,
    "authorId"   TEXT NOT NULL,
    "mediaUrl"   TEXT NOT NULL,
    "mediaType"  TEXT NOT NULL DEFAULT 'image',
    "caption"    TEXT,
    "bgColor"    TEXT,
    "visibility" TEXT NOT NULL DEFAULT 'public',
    "createdAt"  TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt"  TIMESTAMP(3) NOT NULL,
    CONSTRAINT "Story_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "Story_authorId_createdAt_idx" ON "Story"("authorId","createdAt");
CREATE INDEX "Story_expiresAt_idx" ON "Story"("expiresAt");
ALTER TABLE "Story" ADD CONSTRAINT "Story_authorId_fkey" FOREIGN KEY ("authorId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ストーリーの既読/リアクション
CREATE TABLE "StoryView" (
    "id"       TEXT NOT NULL,
    "storyId"  TEXT NOT NULL,
    "viewerId" TEXT NOT NULL,
    "reaction" TEXT,
    "viewedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "StoryView_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "StoryView_storyId_viewerId_key" ON "StoryView"("storyId","viewerId");
CREATE INDEX "StoryView_storyId_idx" ON "StoryView"("storyId");
ALTER TABLE "StoryView" ADD CONSTRAINT "StoryView_storyId_fkey"  FOREIGN KEY ("storyId")  REFERENCES "Story"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "StoryView" ADD CONSTRAINT "StoryView_viewerId_fkey" FOREIGN KEY ("viewerId") REFERENCES "User"("id")  ON DELETE CASCADE ON UPDATE CASCADE;

-- ノート(DM一覧上部の一言ステータス。1ユーザー1件)
CREATE TABLE "Note" (
    "id"         TEXT NOT NULL,
    "authorId"   TEXT NOT NULL,
    "text"       TEXT NOT NULL,
    "visibility" TEXT NOT NULL DEFAULT 'followers',
    "createdAt"  TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt"  TIMESTAMP(3) NOT NULL,
    CONSTRAINT "Note_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "Note_authorId_key" ON "Note"("authorId");
CREATE INDEX "Note_expiresAt_idx" ON "Note"("expiresAt");
ALTER TABLE "Note" ADD CONSTRAINT "Note_authorId_fkey" FOREIGN KEY ("authorId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
