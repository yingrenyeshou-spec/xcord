-- O-NEW132 第2段階: 過去の対戦相手 (直近100人) のサーバー保存。
-- スマッシュタグとは分離し、fighterEndMatch が全ペアを upsert する。
CREATE TABLE "FighterPastOpponent" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "opponentId" TEXT NOT NULL,
    "charId" TEXT NOT NULL,
    "wins" INTEGER NOT NULL DEFAULT 0,
    "losses" INTEGER NOT NULL DEFAULT 0,
    "draws" INTEGER NOT NULL DEFAULT 0,
    "lastPlayedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FighterPastOpponent_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "FighterPastOpponent_userId_opponentId_key" ON "FighterPastOpponent"("userId", "opponentId");
CREATE INDEX "FighterPastOpponent_userId_lastPlayedAt_idx" ON "FighterPastOpponent"("userId", "lastPlayedAt");
CREATE INDEX "FighterPastOpponent_opponentId_idx" ON "FighterPastOpponent"("opponentId");

ALTER TABLE "FighterPastOpponent" ADD CONSTRAINT "FighterPastOpponent_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "FighterPastOpponent" ADD CONSTRAINT "FighterPastOpponent_opponentId_fkey" FOREIGN KEY ("opponentId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
