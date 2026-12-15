ALTER TABLE "LiveStream"
  ADD COLUMN IF NOT EXISTS "archiveEnabled" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS "archiveStatus" TEXT NOT NULL DEFAULT 'waiting',
  ADD COLUMN IF NOT EXISTS "archiveEgressId" TEXT,
  ADD COLUMN IF NOT EXISTS "archiveObjectKey" TEXT,
  ADD COLUMN IF NOT EXISTS "archiveFileSizeBytes" BIGINT,
  ADD COLUMN IF NOT EXISTS "archiveDurationSec" INTEGER,
  ADD COLUMN IF NOT EXISTS "archiveStartedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "archiveReadyAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "archiveError" VARCHAR(500);

CREATE INDEX IF NOT EXISTS "LiveStream_creatorId_archiveStatus_endedAt_idx"
  ON "LiveStream"("creatorId", "archiveStatus", "endedAt");
