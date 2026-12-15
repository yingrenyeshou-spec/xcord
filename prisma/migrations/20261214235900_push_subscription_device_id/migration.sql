-- 2026-12-14 連続スイープ 2341 #1: PushSubscription に deviceId を追加する。
-- 端末ログアウト時にその端末の購読だけを削除するための端末対応付け
-- (xcord.device Cookie / LoginSession.deviceId と同じ値)。
-- 既存行は NULL のまま互換。NULL 行は端末を特定できないため
-- 端末ログアウト時に安全側で一緒に削除され、現端末は再登録で
-- deviceId 付きになる。パスワード変更時は全購読を削除する。
-- 適用方法: `npx prisma migrate deploy` (Render のデプロイ時、start で実行)。

ALTER TABLE "PushSubscription" ADD COLUMN IF NOT EXISTS "deviceId" TEXT;

CREATE INDEX IF NOT EXISTS "PushSubscription_userId_deviceId_idx"
    ON "PushSubscription"("userId", "deviceId");
