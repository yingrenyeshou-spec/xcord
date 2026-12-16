ALTER TABLE "LiveStream" ADD COLUMN "scheduledAt" TIMESTAMP(3);
ALTER TABLE "LiveStream" ADD COLUMN "pinnedMessageId" TEXT;
CREATE TABLE "LiveStreamBan" (
  "id" TEXT NOT NULL,
  "creatorId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "until" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "LiveStreamBan_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "LiveStreamBan_creatorId_userId_key" ON "LiveStreamBan"("creatorId", "userId");
