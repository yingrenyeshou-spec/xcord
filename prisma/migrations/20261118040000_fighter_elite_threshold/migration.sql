-- エリートスマッシュ (P1-4) 用のキャラ別しきい値。
-- threshold: このレート以上がエリート (1日1回サーバーが再計算)。
-- playerCount < 20 のキャラは threshold 2000 (固定)。
CREATE TABLE "FighterEliteThreshold" (
    "charId" TEXT NOT NULL,
    "threshold" INTEGER NOT NULL,
    "playerCount" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "FighterEliteThreshold_pkey" PRIMARY KEY ("charId")
);
