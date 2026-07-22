ALTER TABLE "User" ADD COLUMN "hideOnlineStatus" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "DirectMessage" ADD COLUMN "replyToId" TEXT;
ALTER TABLE "ChannelMessage" ADD COLUMN "replyToId" TEXT;
ALTER TABLE "GroupMessage" ADD COLUMN "replyToId" TEXT;

CREATE INDEX "DirectMessage_replyToId_idx" ON "DirectMessage"("replyToId");
CREATE INDEX "ChannelMessage_replyToId_idx" ON "ChannelMessage"("replyToId");
CREATE INDEX "GroupMessage_replyToId_idx" ON "GroupMessage"("replyToId");

ALTER TABLE "DirectMessage"
  ADD CONSTRAINT "DirectMessage_replyToId_fkey"
  FOREIGN KEY ("replyToId") REFERENCES "DirectMessage"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "ChannelMessage"
  ADD CONSTRAINT "ChannelMessage_replyToId_fkey"
  FOREIGN KEY ("replyToId") REFERENCES "ChannelMessage"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "GroupMessage"
  ADD CONSTRAINT "GroupMessage_replyToId_fkey"
  FOREIGN KEY ("replyToId") REFERENCES "GroupMessage"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;
