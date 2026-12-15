CREATE TABLE "LiveStream" (
  "id" TEXT NOT NULL,
  "roomName" TEXT NOT NULL,
  "title" VARCHAR(100) NOT NULL,
  "description" VARCHAR(500),
  "visibility" TEXT NOT NULL DEFAULT 'public',
  "status" TEXT NOT NULL DEFAULT 'starting',
  "creatorId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "startedAt" TIMESTAMP(3),
  "endedAt" TIMESTAMP(3),
  CONSTRAINT "LiveStream_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "LiveStreamMessage" (
  "id" TEXT NOT NULL,
  "streamId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "content" VARCHAR(500) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "LiveStreamMessage_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "LiveStream_roomName_key" ON "LiveStream"("roomName");
CREATE INDEX "LiveStream_status_createdAt_idx" ON "LiveStream"("status", "createdAt");
CREATE INDEX "LiveStream_creatorId_status_idx" ON "LiveStream"("creatorId", "status");
CREATE INDEX "LiveStreamMessage_streamId_createdAt_idx" ON "LiveStreamMessage"("streamId", "createdAt");
CREATE INDEX "LiveStreamMessage_userId_createdAt_idx" ON "LiveStreamMessage"("userId", "createdAt");

ALTER TABLE "LiveStream"
  ADD CONSTRAINT "LiveStream_creatorId_fkey"
  FOREIGN KEY ("creatorId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "LiveStreamMessage"
  ADD CONSTRAINT "LiveStreamMessage_streamId_fkey"
  FOREIGN KEY ("streamId") REFERENCES "LiveStream"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "LiveStreamMessage"
  ADD CONSTRAINT "LiveStreamMessage_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
