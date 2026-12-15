-- 2026-12-15 連続スイープ 0541 DM #5: DM送信の冪等キー。
-- 応答喪失時の再送で同じキーが来たら保存済み行を返す。
ALTER TABLE "DirectMessage" ADD COLUMN IF NOT EXISTS "clientMessageId" TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS "DirectMessage_senderId_clientMessageId_key"
  ON "DirectMessage"("senderId", "clientMessageId");

-- 2026-12-15 連続スイープ 0541 DM #6: アップロード台帳。
-- 未参照のまま7日経ったアップロードを定期掃除で消すための記録。
CREATE TABLE IF NOT EXISTS "UploadLedger" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "url" TEXT NOT NULL,
  "fileId" TEXT,
  "folder" TEXT NOT NULL,
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "UploadLedger_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "UploadLedger_url_key" ON "UploadLedger"("url");
CREATE INDEX IF NOT EXISTS "UploadLedger_createdAt_idx" ON "UploadLedger"("createdAt");
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'UploadLedger_userId_fkey'
  ) THEN
    ALTER TABLE "UploadLedger"
      ADD CONSTRAINT "UploadLedger_userId_fkey"
      FOREIGN KEY ("userId") REFERENCES "User"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
