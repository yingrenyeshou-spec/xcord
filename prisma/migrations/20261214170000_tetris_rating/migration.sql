-- テトリス・クイックマッチの戦闘力 (2026-12-14)。Elo 方式・シーズンなし。
CREATE TABLE "TetrisRating" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "rating" INTEGER NOT NULL DEFAULT 1500,
    "wins" INTEGER NOT NULL DEFAULT 0,
    "losses" INTEGER NOT NULL DEFAULT 0,
    "peak" INTEGER NOT NULL DEFAULT 1500,
    "streak" INTEGER NOT NULL DEFAULT 0,
    "bestStreak" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TetrisRating_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "TetrisRating_userId_key" ON "TetrisRating"("userId");
CREATE INDEX "TetrisRating_rating_idx" ON "TetrisRating"("rating");
