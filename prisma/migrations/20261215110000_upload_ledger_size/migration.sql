-- 2026-12-15 連続スイープ 0941 A #1: アップロード日次総量クォータ用に
-- 台帳へバイト数を記録する。未着地でも /api/upload は best-effort で
-- 動く (size なし記録へフォールバック)。
ALTER TABLE "UploadLedger" ADD COLUMN IF NOT EXISTS "size" INTEGER NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS "UploadLedger_userId_createdAt_idx"
  ON "UploadLedger"("userId", "createdAt");
