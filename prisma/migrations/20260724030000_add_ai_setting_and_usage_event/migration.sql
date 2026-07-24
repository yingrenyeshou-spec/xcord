-- schema.prisma には既に反映済みだったが、対応するマイグレーションファイルが
-- リポジトリに含まれていなかったため、本番DBに反映されていなかった
-- (20260723010000_add_ai_features と同じ経緯の抜け漏れ)。
-- AiSetting.upsert() / AiUsageEvent.create() が本番で失敗していたのはこれが原因。

CREATE TABLE "AiUsageEvent" (
    "id"          TEXT NOT NULL,
    "provider"    TEXT NOT NULL,
    "model"       TEXT,
    "feature"     TEXT NOT NULL,
    "success"     BOOLEAN NOT NULL DEFAULT true,
    "rateLimited" BOOLEAN NOT NULL DEFAULT false,
    "createdAt"   TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AiUsageEvent_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "AiUsageEvent_provider_createdAt_idx" ON "AiUsageEvent"("provider", "createdAt");
CREATE INDEX "AiUsageEvent_createdAt_idx" ON "AiUsageEvent"("createdAt");

CREATE TABLE "AiSetting" (
    "id"                      TEXT NOT NULL DEFAULT 'global',
    "defaultProvider"         TEXT NOT NULL DEFAULT 'gemini',
    "autoFailoverEnabled"     BOOLEAN NOT NULL DEFAULT true,
    "failoverThresholdPct"    INTEGER NOT NULL DEFAULT 50,
    "overrideProvider"        TEXT,
    "geminiDailyLimit"        INTEGER NOT NULL DEFAULT 1000,
    "groqDailyLimit"          INTEGER NOT NULL DEFAULT 14400,
    "openrouterDailyLimit"    INTEGER NOT NULL DEFAULT 1000,
    "autoPostEnabled"         BOOLEAN NOT NULL DEFAULT false,
    "autoPostIntervalMinutes" INTEGER NOT NULL DEFAULT 180,
    "autoPostLastAt"          TIMESTAMP(3),
    "updatedAt"               TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AiSetting_pkey" PRIMARY KEY ("id")
);