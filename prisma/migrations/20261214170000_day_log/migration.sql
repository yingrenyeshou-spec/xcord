-- 今ログ (setlog風ルーム + BDR/BeReal風 1日1回前後カメラ)。2026-12-14。
CREATE TABLE "LogRoom" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "inviteCode" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "LogRoom_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "LogRoomMember" (
    "id" TEXT NOT NULL,
    "roomId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "joinedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "LogRoomMember_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "LogClip" (
    "id" TEXT NOT NULL,
    "roomId" TEXT NOT NULL,
    "authorId" TEXT NOT NULL,
    "mediaUrl" TEXT NOT NULL,
    "mediaType" TEXT NOT NULL DEFAULT 'video',
    "caption" TEXT,
    "slotAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "LogClip_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "BdrPost" (
    "id" TEXT NOT NULL,
    "authorId" TEXT NOT NULL,
    "frontUrl" TEXT NOT NULL,
    "backUrl" TEXT NOT NULL,
    "caption" TEXT,
    "dayKey" TEXT NOT NULL,
    "isLate" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "BdrPost_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "LogRoom_inviteCode_key" ON "LogRoom"("inviteCode");
CREATE INDEX "LogRoom_ownerId_idx" ON "LogRoom"("ownerId");
CREATE UNIQUE INDEX "LogRoomMember_roomId_userId_key" ON "LogRoomMember"("roomId", "userId");
CREATE INDEX "LogRoomMember_userId_idx" ON "LogRoomMember"("userId");
CREATE UNIQUE INDEX "LogClip_roomId_authorId_slotAt_key" ON "LogClip"("roomId", "authorId", "slotAt");
CREATE INDEX "LogClip_roomId_slotAt_idx" ON "LogClip"("roomId", "slotAt");
CREATE INDEX "LogClip_authorId_createdAt_idx" ON "LogClip"("authorId", "createdAt");
CREATE UNIQUE INDEX "BdrPost_authorId_dayKey_key" ON "BdrPost"("authorId", "dayKey");
CREATE INDEX "BdrPost_dayKey_createdAt_idx" ON "BdrPost"("dayKey", "createdAt");
ALTER TABLE "LogRoom" ADD CONSTRAINT "LogRoom_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "LogRoomMember" ADD CONSTRAINT "LogRoomMember_roomId_fkey" FOREIGN KEY ("roomId") REFERENCES "LogRoom"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "LogRoomMember" ADD CONSTRAINT "LogRoomMember_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "LogClip" ADD CONSTRAINT "LogClip_roomId_fkey" FOREIGN KEY ("roomId") REFERENCES "LogRoom"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "LogClip" ADD CONSTRAINT "LogClip_authorId_fkey" FOREIGN KEY ("authorId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "BdrPost" ADD CONSTRAINT "BdrPost_authorId_fkey" FOREIGN KEY ("authorId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "BdrPromptLog" (
    "id" TEXT NOT NULL,
    "dayKey" TEXT NOT NULL,
    "sentCount" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "BdrPromptLog_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "BdrPromptLog_dayKey_key" ON "BdrPromptLog"("dayKey");
