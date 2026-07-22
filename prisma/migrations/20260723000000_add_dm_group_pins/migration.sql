-- DM欄でDM/グループDMをピン留めできるようにするためのカラムを追加。
-- 会話ごとの中間テーブルは作らず、Userに相手ID/グループIDの配列を持たせるだけのシンプルな実装。
ALTER TABLE "User" ADD COLUMN "pinnedDmIds" TEXT[] DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "User" ADD COLUMN "pinnedGroupIds" TEXT[] DEFAULT ARRAY[]::TEXT[];
