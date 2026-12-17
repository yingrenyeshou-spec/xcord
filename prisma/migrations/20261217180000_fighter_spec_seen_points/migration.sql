-- O-NEW204: ランダムリプレイ観戦の閲覧済み履歴と予想ポイント・連勝を
-- DB 永続化する (従来はサーバー内メモリのみで、再起動・デプロイ・
-- スリープ復帰や閲覧500件超で結果既知のリプレイが再抽選され、
-- ポイント・連勝も消えていた)。
CREATE TABLE IF NOT EXISTS "FighterSpecSeen" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "replayId" TEXT NOT NULL,
    "seenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FighterSpecSeen_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "FighterSpecSeen_userId_replayId_key" ON "FighterSpecSeen"("userId", "replayId");
CREATE INDEX IF NOT EXISTS "FighterSpecSeen_userId_seenAt_idx" ON "FighterSpecSeen"("userId", "seenAt");

CREATE TABLE IF NOT EXISTS "FighterSpecPoints" (
    "userId" TEXT NOT NULL,
    "points" INTEGER NOT NULL DEFAULT 0,
    "streak" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FighterSpecPoints_pkey" PRIMARY KEY ("userId")
);
