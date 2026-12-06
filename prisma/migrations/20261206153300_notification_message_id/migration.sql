-- 2026-12-06 連続スイープ 0741 #3: Notification に messageId を追加。
-- チャンネルメッセージのメンション通知がどのメッセージ由来か分かるようにし、
-- 削除・編集時に該当行だけを削除できるようにする (従来は同じ送信者の最新行を
-- 近似で null 化していた)。
-- NULL 許容・バックフィルなし (既存行は NULL のまま残り、コード側の
-- messageId: null フォールバックで従来どおり扱う)。FK は付けない
-- (entityId と同じく素の文字列で保持する)。
-- prisma migrate diff (schema 変更前後) の出力そのまま。

-- AlterTable
ALTER TABLE "Notification" ADD COLUMN "messageId" TEXT;

-- CreateIndex
CREATE INDEX "Notification_messageId_idx" ON "Notification"("messageId");
