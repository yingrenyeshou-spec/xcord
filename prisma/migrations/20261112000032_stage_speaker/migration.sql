-- ステージチャンネルのスピーカー (聴衆からの昇格)。新規テーブルのみ。

-- CreateTable
CREATE TABLE IF NOT EXISTS "StageSpeaker" (
    "id" TEXT NOT NULL,
    "channelId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "promotedById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StageSpeaker_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "StageSpeaker_channelId_userId_key" ON "StageSpeaker"("channelId", "userId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "StageSpeaker_channelId_idx" ON "StageSpeaker"("channelId");
