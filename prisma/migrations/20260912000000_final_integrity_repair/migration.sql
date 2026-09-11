-- Xcord live schema integrity repair; safe to run repeatedly.
ALTER TABLE "ChannelMessage" ADD COLUMN IF NOT EXISTS "isSystem" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "LoginSession" ADD COLUMN IF NOT EXISTS "deviceId" TEXT;
ALTER TABLE "LoginSession" ADD COLUMN IF NOT EXISTS "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
DROP INDEX IF EXISTS "LoginSession_deviceId_key";
UPDATE "LoginSession" SET "deviceId" = NULL WHERE "deviceId" IS NOT NULL AND btrim("deviceId") = '';
WITH ranked AS (
  SELECT id, ROW_NUMBER() OVER (PARTITION BY "userId", "deviceId" ORDER BY "lastSeenAt" DESC NULLS LAST, "createdAt" DESC, id DESC) AS rn
  FROM "LoginSession"
  WHERE "deviceId" IS NOT NULL
)
DELETE FROM "LoginSession" ls
USING ranked r
WHERE ls.id = r.id AND r.rn > 1;
DROP INDEX IF EXISTS "LoginSession_userId_deviceId_key";
CREATE UNIQUE INDEX IF NOT EXISTS "LoginSession_userId_deviceId_key" ON "LoginSession"("userId", "deviceId") WHERE "deviceId" IS NOT NULL;
CREATE TABLE IF NOT EXISTS "AccountSwitchToken" (
  "id" TEXT NOT NULL, "userId" TEXT NOT NULL, "tokenHash" TEXT NOT NULL, "deviceId" TEXT,
  "expiresAt" TIMESTAMP(3) NOT NULL, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "lastUsedAt" TIMESTAMP(3),
  CONSTRAINT "AccountSwitchToken_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "AccountSwitchToken_tokenHash_key" ON "AccountSwitchToken"("tokenHash");
CREATE INDEX IF NOT EXISTS "AccountSwitchToken_userId_expiresAt_idx" ON "AccountSwitchToken"("userId", "expiresAt");
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'AccountSwitchToken_userId_fkey') THEN
    ALTER TABLE "AccountSwitchToken" ADD CONSTRAINT "AccountSwitchToken_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
