CREATE TABLE "TetrisRatingHistory" (
    "id" TEXT NOT NULL,
    "matchId" TEXT NOT NULL,
    "ratingUserKey" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TetrisRatingHistory_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "TetrisRatingHistory_matchId_ratingUserKey_key" ON "TetrisRatingHistory"("matchId", "ratingUserKey");
CREATE INDEX "TetrisRatingHistory_ratingUserKey_createdAt_idx" ON "TetrisRatingHistory"("ratingUserKey", "createdAt");
