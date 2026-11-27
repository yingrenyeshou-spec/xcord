-- Gartic #2 (2026-11-27 日次サーバー側 #1): GameChain の一意制約を
-- (gameId, originUserId) から (gameId, position) に変える。
-- 旧制約では sandwich (2N 本) / solo (6 本) の追加チェーンが originUserId の
-- 巡回重複で skipDuplicates に黙って捨てられ、gameTotalSteps (= chains.length)
-- が縮んでいた。position は開始時に 0..chainCount-1 を一意に振るため、
-- 新制約では全チェーンが残る。既存行の position は開始時に人数分の
-- 0..N-1 を一意に振っていた (ソケット開始・applyGameStart とも) ため、
-- 新しい一意インデックスと衝突しない。
DROP INDEX IF EXISTS "GameChain_gameId_originUserId_key";
CREATE UNIQUE INDEX IF NOT EXISTS "GameChain_gameId_position_key" ON "GameChain"("gameId", "position");
