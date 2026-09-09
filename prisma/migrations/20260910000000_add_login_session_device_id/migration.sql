-- Stable browser/device identifier used to prevent duplicate login-device
-- records when the same browser/account signs in repeatedly.
ALTER TABLE "LoginSession"
ADD COLUMN IF NOT EXISTS "deviceId" TEXT;

-- Keep the newest session for each device and detach older duplicates before
-- creating the unique index. NULL remains allowed for legacy/non-cookie sessions.
WITH ranked AS (
  SELECT "id",
         ROW_NUMBER() OVER (
           PARTITION BY "deviceId"
           ORDER BY "lastSeenAt" DESC NULLS LAST, "createdAt" DESC, "id" DESC
         ) AS row_number
  FROM "LoginSession"
  WHERE "deviceId" IS NOT NULL
)
UPDATE "LoginSession" AS session
SET "deviceId" = NULL
WHERE session."id" IN (
  SELECT "id" FROM ranked WHERE row_number > 1
);

CREATE UNIQUE INDEX IF NOT EXISTS "LoginSession_deviceId_key"
ON "LoginSession"("deviceId");
