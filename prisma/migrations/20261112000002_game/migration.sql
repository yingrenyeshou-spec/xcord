-- 伝言ゲーム (Gartic Phone 風・Normal モードのみ。監査 §8)。すべて IF NOT EXISTS /
-- CREATE INDEX IF NOT EXISTS で繰り返し実行しても安全な形。既存データへの影響なし
-- (新規テーブルのみ)。GameStep.text は最大 140 文字をアプリ側で検証する。
-- サーバー再起動時の in-progress ゲームの cancelled 化は server.js の起動時処理で行う
-- (この SQL では既存行を触らない)。

CREATE TABLE IF NOT EXISTS "Game" (
  "id" TEXT NOT NULL,
  "serverId" TEXT NOT NULL,
  "channelId" TEXT NOT NULL,
  "hostId" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'lobby',
  "roundLength" INTEGER NOT NULL DEFAULT 60,
  "maxPlayers" INTEGER NOT NULL DEFAULT 10,
  "currentStep" INTEGER NOT NULL DEFAULT 0,
  "stepEndsAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "Game_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "GamePlayer" (
  "id" TEXT NOT NULL,
  "gameId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "isHost" BOOLEAN NOT NULL DEFAULT false,
  "joinedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "leftAt" TIMESTAMP(3),
  CONSTRAINT "GamePlayer_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "GameChain" (
  "id" TEXT NOT NULL,
  "gameId" TEXT NOT NULL,
  "originUserId" TEXT NOT NULL,
  "position" INTEGER NOT NULL,
  CONSTRAINT "GameChain_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "GameStep" (
  "id" TEXT NOT NULL,
  "chainId" TEXT NOT NULL,
  "stepIndex" INTEGER NOT NULL,
  "kind" TEXT NOT NULL,
  "authorId" TEXT NOT NULL,
  "text" TEXT,
  "imageUrl" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "GameStep_pkey" PRIMARY KEY ("id")
);

-- 外部キー (すべて onDelete Cascade。サーバー/チャンネル/ユーザーの削除でゲームも消える)
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'Game_serverId_fkey') THEN
    ALTER TABLE "Game" ADD CONSTRAINT "Game_serverId_fkey" FOREIGN KEY ("serverId") REFERENCES "Server"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'Game_channelId_fkey') THEN
    ALTER TABLE "Game" ADD CONSTRAINT "Game_channelId_fkey" FOREIGN KEY ("channelId") REFERENCES "Channel"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'Game_hostId_fkey') THEN
    ALTER TABLE "Game" ADD CONSTRAINT "Game_hostId_fkey" FOREIGN KEY ("hostId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'GamePlayer_gameId_fkey') THEN
    ALTER TABLE "GamePlayer" ADD CONSTRAINT "GamePlayer_gameId_fkey" FOREIGN KEY ("gameId") REFERENCES "Game"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'GamePlayer_userId_fkey') THEN
    ALTER TABLE "GamePlayer" ADD CONSTRAINT "GamePlayer_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'GameChain_gameId_fkey') THEN
    ALTER TABLE "GameChain" ADD CONSTRAINT "GameChain_gameId_fkey" FOREIGN KEY ("gameId") REFERENCES "Game"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'GameStep_chainId_fkey') THEN
    ALTER TABLE "GameStep" ADD CONSTRAINT "GameStep_chainId_fkey" FOREIGN KEY ("chainId") REFERENCES "GameChain"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'GameStep_authorId_fkey') THEN
    ALTER TABLE "GameStep" ADD CONSTRAINT "GameStep_authorId_fkey" FOREIGN KEY ("authorId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

-- 一意制約 (@@unique)
CREATE UNIQUE INDEX IF NOT EXISTS "GamePlayer_gameId_userId_key" ON "GamePlayer"("gameId", "userId");
CREATE UNIQUE INDEX IF NOT EXISTS "GameChain_gameId_originUserId_key" ON "GameChain"("gameId", "originUserId");
CREATE UNIQUE INDEX IF NOT EXISTS "GameStep_chainId_stepIndex_key" ON "GameStep"("chainId", "stepIndex");

-- インデックス (@@index)
CREATE INDEX IF NOT EXISTS "Game_channelId_status_idx" ON "Game"("channelId", "status");
CREATE INDEX IF NOT EXISTS "Game_serverId_createdAt_idx" ON "Game"("serverId", "createdAt");
CREATE INDEX IF NOT EXISTS "GamePlayer_gameId_idx" ON "GamePlayer"("gameId");
CREATE INDEX IF NOT EXISTS "GameChain_gameId_idx" ON "GameChain"("gameId");
CREATE INDEX IF NOT EXISTS "GameStep_chainId_stepIndex_idx" ON "GameStep"("chainId", "stepIndex");
