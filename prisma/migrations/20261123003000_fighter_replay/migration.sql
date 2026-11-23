-- CreateTable
CREATE TABLE "FighterReplay" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "title" TEXT,
    "stageId" TEXT,
    "playerCount" INTEGER NOT NULL DEFAULT 2,
    "data" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FighterReplay_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "FighterReplay_userId_idx" ON "FighterReplay"("userId");

-- CreateIndex
CREATE INDEX "FighterReplay_createdAt_idx" ON "FighterReplay"("createdAt");
