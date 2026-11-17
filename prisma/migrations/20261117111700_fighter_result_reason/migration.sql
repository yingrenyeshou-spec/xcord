-- ファイター対戦の結果に終了理由を記録する (139 P0-H)。
-- "ko" / "timeout" / "opponent-left" / "disconnect" / "disconnect-both"。
-- 切断ペナルティの集計 (userId, game, createdAt) 用のインデックスも追加する。
-- 既存の行は reason=NULL のままでよい (カラム追加のみ)。
ALTER TABLE "GameResult" ADD COLUMN "reason" TEXT;
CREATE INDEX IF NOT EXISTS "GameResult_userId_game_createdAt_idx" ON "GameResult" ("userId", "game", "createdAt");
