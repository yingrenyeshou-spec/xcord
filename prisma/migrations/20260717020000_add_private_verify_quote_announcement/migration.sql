-- AlterTable
ALTER TABLE "User"
  ADD COLUMN "isPrivate" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "isVerified" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "Post"
  ADD COLUMN "quotePostId" TEXT,
  ADD COLUMN "isAnnouncement" BOOLEAN NOT NULL DEFAULT false;

-- CreateIndex
CREATE INDEX "Post_quotePostId_idx" ON "Post"("quotePostId");

-- AddForeignKey
ALTER TABLE "Post"
  ADD CONSTRAINT "Post_quotePostId_fkey"
  FOREIGN KEY ("quotePostId") REFERENCES "Post"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;
