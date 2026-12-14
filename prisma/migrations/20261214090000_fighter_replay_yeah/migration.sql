-- O-NEW102 第1段階: 共有リプレイの Yeah! (いいね)。
-- FighterReplay.yeahCount は人気順ソート用の非正規化カウンタ
-- (FighterReplayYeah 行とトランザクションで同期する)。
ALTER TABLE "FighterReplay" ADD COLUMN "yeahCount" INTEGER NOT NULL DEFAULT 0;

CREATE TABLE "FighterReplayYeah" (
    "id" TEXT NOT NULL,
    "replayId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FighterReplayYeah_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "FighterReplayYeah_replayId_userId_key" ON "FighterReplayYeah"("replayId", "userId");
CREATE INDEX "FighterReplayYeah_replayId_idx" ON "FighterReplayYeah"("replayId");
CREATE INDEX "FighterReplayYeah_createdAt_idx" ON "FighterReplayYeah"("createdAt");

ALTER TABLE "FighterReplayYeah" ADD CONSTRAINT "FighterReplayYeah_replayId_fkey" FOREIGN KEY ("replayId") REFERENCES "FighterReplay"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "FighterReplayYeah" ADD CONSTRAINT "FighterReplayYeah_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
