-- GameResult.score を Int (32bit) から BigInt へ変更する。
-- クリッカーの累計獲得は 2,147,483,647 (INT_MAX) をすぐに超えるため、
-- ランキングの値が上限に張り付いて全員同点になっていた。
-- 既存の値はそのまま BIGINT へ変換される (データの損失なし)。
ALTER TABLE "GameResult" ALTER COLUMN "score" TYPE BIGINT;
