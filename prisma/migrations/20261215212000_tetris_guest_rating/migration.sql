-- テトリス・ゲスト戦闘力 (2026-12-15)。
-- ゲストが絡む試合をフリー対戦にせず、ゲストにも永続する戦闘力・
-- 勝敗・ランキング反映を持たせる。guestId と IP は生値を保存せず
-- ハッシュだけを保存する。ログイン済み側にはゲスト戦ゲインの
-- 1日上限管理列を足す。

ALTER TABLE "TetrisRating"
    ADD COLUMN "guestGainDate" TEXT,
    ADD COLUMN "guestGainToday" INTEGER NOT NULL DEFAULT 0;

CREATE TABLE "TetrisGuestRating" (
    "id" TEXT NOT NULL,
    "guestKeyHash" TEXT NOT NULL,
    "displayName" TEXT NOT NULL,
    "nameKey" TEXT NOT NULL,
    "rating" INTEGER NOT NULL DEFAULT 1500,
    "wins" INTEGER NOT NULL DEFAULT 0,
    "losses" INTEGER NOT NULL DEFAULT 0,
    "peak" INTEGER NOT NULL DEFAULT 1500,
    "streak" INTEGER NOT NULL DEFAULT 0,
    "bestStreak" INTEGER NOT NULL DEFAULT 0,
    "dailyGainDate" TEXT,
    "dailyGainToday" INTEGER NOT NULL DEFAULT 0,
    "lastIpHash" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TetrisGuestRating_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "TetrisGuestRating_guestKeyHash_key" ON "TetrisGuestRating"("guestKeyHash");
CREATE UNIQUE INDEX "TetrisGuestRating_nameKey_key" ON "TetrisGuestRating"("nameKey");
CREATE INDEX "TetrisGuestRating_rating_idx" ON "TetrisGuestRating"("rating");
