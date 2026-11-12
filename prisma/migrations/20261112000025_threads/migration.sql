-- AlterTable
ALTER TABLE "Channel" ADD COLUMN "threadOfId" TEXT;
ALTER TABLE "Channel" ADD COLUMN "rootMessageId" TEXT;
ALTER TABLE "Channel" ADD COLUMN "archivedAt" TIMESTAMP(3);
ALTER TABLE "Channel" ADD COLUMN "createdById" TEXT;

-- CreateIndex
CREATE INDEX "Channel_threadOfId_idx" ON "Channel"("threadOfId");

-- AddForeignKey
ALTER TABLE "Channel" ADD CONSTRAINT "Channel_rootMessageId_fkey" FOREIGN KEY ("rootMessageId") REFERENCES "ChannelMessage"("id") ON DELETE SET NULL ON UPDATE CASCADE;
