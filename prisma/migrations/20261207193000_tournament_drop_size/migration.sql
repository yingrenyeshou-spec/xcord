-- 固定人数の撤廃 (2026-12-07 D班)。
-- 参加人数は推薦で集まった承認済み候補の数で決まるため、Tournament.size
-- カラムを落とす。settings JSON 内の size はコード側で無視する
-- (既存行の JSON はこのマイグレーションでは触らない)。
-- 旧エクスポートの tournament.settings.size も import 時に無視される。
ALTER TABLE "Tournament" DROP COLUMN "size";
