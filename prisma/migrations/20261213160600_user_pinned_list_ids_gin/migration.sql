-- 2026-12-13 連続スイープ 1541 #60: pinnedListIds (配列カラム) に GIN
-- インデックスを付ける。リスト詳細の pinCount・非公開化／削除時の
-- ピン掃除は pinnedListIds: { has: id } で検索するが、索引が無く
-- ユーザー全件走査になっていた。
-- コード側は同バッチで pinCount の所有者限定・掃除のチャンク化も行う
-- ため、このマイグレーション未適用でも動作は止まらない (遅いだけ)。
-- 適用方法: `npx prisma migrate deploy` (Render のデプロイ時)。
-- schema.prisma には載せていない (部分インデックス等の手作業
-- マイグレーションと同じ扱い。Prisma の @@index type: Gin は
-- スキーマ全体の差分検出に影響するため)。

-- CreateIndex
CREATE INDEX IF NOT EXISTS "User_pinnedListIds_gin_idx"
    ON "User" USING GIN ("pinnedListIds");
