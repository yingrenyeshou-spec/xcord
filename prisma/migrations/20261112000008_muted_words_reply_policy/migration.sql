-- AlterTable
ALTER TABLE "Post" ADD COLUMN "replyPolicy" TEXT NOT NULL DEFAULT 'everyone';
-- CreateTable
CREATE TABLE "MutedWord" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "word" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "MutedWord_pkey" PRIMARY KEY ("id")
);
-- CreateIndex
CREATE UNIQUE INDEX "MutedWord_userId_word_key" ON "MutedWord"("userId", "word");
CREATE INDEX "MutedWord_userId_idx" ON "MutedWord"("userId");
-- AddForeignKey
ALTER TABLE "MutedWord" ADD CONSTRAINT "MutedWord_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
