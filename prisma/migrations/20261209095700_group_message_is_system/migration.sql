-- 2026-12-09 日次 #5: GroupMessage に isSystem を追加 (ChannelMessage.isSystem と同型)。
-- メンバー変動・名前変更・オーナー譲渡を履歴に残すシステムメッセージ行用。
-- 既存行は false のまま残り、コード側は isSystem=true の行だけを中央寄せの
-- グレー行として表示する。DB が無い環境のため手書き (prisma migrate diff の
-- 出力相当。ALTER TABLE 1文のみ)。

-- AlterTable
ALTER TABLE "GroupMessage" ADD COLUMN "isSystem" BOOLEAN NOT NULL DEFAULT false;
