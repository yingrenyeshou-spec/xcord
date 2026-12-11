-- 2026-12-11 連続スイープ 1341 #9: GroupMessage に pinned を追加 (ChannelMessage.pinned と同型)。
-- チャンネルと同じ方式でグループメッセージのピン留めをする。
-- 既存行は false のまま残る。DB が無い環境のため手書き (prisma migrate diff の
-- 出力相当。ALTER TABLE 1文のみ)。
-- AlterTable
ALTER TABLE "GroupMessage" ADD COLUMN "pinned" BOOLEAN NOT NULL DEFAULT false;
