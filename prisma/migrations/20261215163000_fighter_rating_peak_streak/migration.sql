-- スマブラ戦闘力に歴代最高 (peak)・連勝 (streak)・最長連勝 (bestStreak) を追加。
-- 既存行の peak は現在値と初期値 1500 の大きい方で埋める (過去の最高は
-- 記録が無いため、少なくとも現在値・初期値を下回らないようにする)。
ALTER TABLE "FighterRating" ADD COLUMN "peak" INTEGER NOT NULL DEFAULT 1500;
ALTER TABLE "FighterRating" ADD COLUMN "streak" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "FighterRating" ADD COLUMN "bestStreak" INTEGER NOT NULL DEFAULT 0;

UPDATE "FighterRating" SET "peak" = "rating" WHERE "rating" > 1500;
