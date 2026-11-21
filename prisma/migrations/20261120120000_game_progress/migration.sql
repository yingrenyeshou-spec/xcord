-- 2026-11-20 ゲーム進行状況のアカウント同期 (GameProgress)。
-- 1ユーザー×1ゲームで1行。data は各ゲームのローカルセーブと同形の JSON。
-- updatedAt が新しい方を採用する (LWW)。リズムの曲別ベストは data 内で max マージ。
CREATE TABLE "GameProgress" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "game" TEXT NOT NULL,
    "data" JSONB NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GameProgress_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "GameProgress_userId_game_key" ON "GameProgress"("userId", "game");
CREATE INDEX "GameProgress_userId_idx" ON "GameProgress"("userId");
