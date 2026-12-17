-- サイト間ログイン引き継ぎ (2026-12-17): 60秒・1回限りのトークン。
CREATE TABLE IF NOT EXISTS "SiteTransferToken" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "clientHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SiteTransferToken_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "SiteTransferToken_tokenHash_key" ON "SiteTransferToken"("tokenHash");
CREATE INDEX IF NOT EXISTS "SiteTransferToken_userId_expiresAt_idx" ON "SiteTransferToken"("userId", "expiresAt");
DO $$ BEGIN
  ALTER TABLE "SiteTransferToken" ADD CONSTRAINT "SiteTransferToken_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
