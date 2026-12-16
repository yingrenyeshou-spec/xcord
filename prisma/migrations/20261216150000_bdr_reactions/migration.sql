-- BeReal 風投稿へのリアクション (2026-12-16)
CREATE TABLE "BdrReaction" (
    "id" TEXT NOT NULL,
    "postId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "emoji" VARCHAR(16) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "BdrReaction_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "BdrReaction_postId_userId_key" ON "BdrReaction"("postId", "userId");
CREATE INDEX "BdrReaction_userId_idx" ON "BdrReaction"("userId");
ALTER TABLE "BdrReaction" ADD CONSTRAINT "BdrReaction_postId_fkey" FOREIGN KEY ("postId") REFERENCES "BdrPost"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "BdrReaction" ADD CONSTRAINT "BdrReaction_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
