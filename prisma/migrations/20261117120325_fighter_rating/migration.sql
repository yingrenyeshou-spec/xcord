-- クイックプレイ (GSP/戦闘力) 用のキャラ別 Elo レート (P1-1)。
-- 初期レート 1500、K=32。勝敗で wins/losses も数える。
-- オンライン対戦の終了時にサーバー側で upsert する。
CREATE TABLE "FighterRating" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "charId" TEXT NOT NULL,
    "rating" INTEGER NOT NULL DEFAULT 1500,
    "wins" INTEGER NOT NULL DEFAULT 0,
    "losses" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "FighterRating_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "FighterRating_userId_charId_key" ON "FighterRating" ("userId", "charId");
CREATE INDEX "FighterRating_userId_idx" ON "FighterRating" ("userId");
