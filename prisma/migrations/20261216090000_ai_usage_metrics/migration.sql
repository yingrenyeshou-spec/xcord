ALTER TABLE "AiUsageEvent"
  ADD COLUMN IF NOT EXISTS "inputTokens" INTEGER,
  ADD COLUMN IF NOT EXISTS "outputTokens" INTEGER,
  ADD COLUMN IF NOT EXISTS "totalTokens" INTEGER,
  ADD COLUMN IF NOT EXISTS "sourceCount" INTEGER,
  ADD COLUMN IF NOT EXISTS "serverToolCount" INTEGER;

CREATE INDEX IF NOT EXISTS "AiUsageEvent_provider_feature_createdAt_idx"
  ON "AiUsageEvent"("provider", "feature", "createdAt");
