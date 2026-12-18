-- クリッカー・ランキングの精度改善 (2026-12-18)。
-- 累計コインは int64 (9e18) にクランプされるため、第二の世界以降の
-- プレイヤーが全員同点になっていた。到達した世界 (tier) と、
-- 累計の対数 (scoreLog = floor(log10(score)*1000)) を保存して
-- 「世界が上 → 対数が大きい → 累計が大きい」の順で並べられるようにする。
-- 既存のクリッカー行は scoreLog を対数から補完する (tier は不明なので NULL)。

ALTER TABLE "GameResult" ADD COLUMN "tier" INTEGER;
ALTER TABLE "GameResult" ADD COLUMN "scoreLog" INTEGER;

UPDATE "GameResult"
SET "scoreLog" = FLOOR(LOG(10.0, GREATEST("score", 1)) * 1000)::INTEGER
WHERE "game" = 'clicker' AND "score" IS NOT NULL AND "score" > 1;
