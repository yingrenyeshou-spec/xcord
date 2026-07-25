-- AI Studio会話のアカウント同期用テーブル
CREATE TABLE IF NOT EXISTS "AiStudioSession" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "title" TEXT NOT NULL DEFAULT '新しい会話',
  "titleGenerated" BOOLEAN NOT NULL DEFAULT false,
  "model" TEXT NOT NULL DEFAULT 'auto',
  "messages" JSONB NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "AiStudioSession_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "AiStudioSession_userId_updatedAt_idx" ON "AiStudioSession"("userId", "updatedAt");

ALTER TABLE "AiStudioSession"
  ADD CONSTRAINT "AiStudioSession_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ユーザーがAIに渡したい補足データ
ALTER TABLE "User"
  ADD COLUMN IF NOT EXISTS "aiPersonaNotes" TEXT;
