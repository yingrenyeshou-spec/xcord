-- AlterTable
ALTER TABLE "ChannelMessage" ADD COLUMN "forwardedFromId" TEXT;
-- AddForeignKey
ALTER TABLE "ChannelMessage" ADD CONSTRAINT "ChannelMessage_forwardedFromId_fkey" FOREIGN KEY ("forwardedFromId") REFERENCES "ChannelMessage"("id") ON DELETE SET NULL ON UPDATE CASCADE;
