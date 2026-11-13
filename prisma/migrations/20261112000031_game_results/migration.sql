-- ミニゲームの結果 (サーバー保存・全体ランキング用)。新規テーブルのみ。
-- result は win | loss | draw。score はソロゲームのベスト値
-- (大きいほど良いよう正規化済み。タイム系は負の秒数で送る)。

-- CreateTable
CREATE TABLE IF NOT EXISTS "GameResult" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "game" TEXT NOT NULL,
    "result" TEXT NOT NULL,
    "score" INTEGER,
    "opponentId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GameResult_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "GameResult_game_createdAt_idx" ON "GameResult"("game", "createdAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "GameResult_userId_game_idx" ON "GameResult"("userId", "game");
