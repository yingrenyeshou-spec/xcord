-- P0 残り分 (C1 / B5 / F6)。繰り返し実行しても安全な形で書く。

-- C1: 既存の平文パスワードを NULL 化する。カラム自体は残す (DROP はしない)。
-- 注意: この UPDATE では DB 内の値は消えるが、既に Backblaze B2 バックアップへ
-- コピーされた平文値はコードでは消せない。バックアップの削除・ローテーションは
-- 別途の運用判断が必要 (IMPLEMENTATION.md 参照)。
UPDATE "SupportTicket" SET "newPassword" = NULL WHERE "newPassword" IS NOT NULL;

-- B5: 鍵アカウントへのフォロー申請
CREATE TABLE IF NOT EXISTS "FollowRequest" (
  "id" TEXT NOT NULL,
  "requesterId" TEXT NOT NULL,
  "targetId" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'pending',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "resolvedAt" TIMESTAMP(3),
  CONSTRAINT "FollowRequest_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "FollowRequest_requesterId_targetId_status_key" ON "FollowRequest"("requesterId", "targetId", "status");
CREATE INDEX IF NOT EXISTS "FollowRequest_targetId_status_idx" ON "FollowRequest"("targetId", "status");
CREATE INDEX IF NOT EXISTS "FollowRequest_requesterId_status_idx" ON "FollowRequest"("requesterId", "status");
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'FollowRequest_requesterId_fkey') THEN
    ALTER TABLE "FollowRequest" ADD CONSTRAINT "FollowRequest_requesterId_fkey" FOREIGN KEY ("requesterId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'FollowRequest_targetId_fkey') THEN
    ALTER TABLE "FollowRequest" ADD CONSTRAINT "FollowRequest_targetId_fkey" FOREIGN KEY ("targetId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

-- F6: 期限付き・回数制限付きの招待コード (複数発行)
CREATE TABLE IF NOT EXISTS "ServerInvite" (
  "id" TEXT NOT NULL,
  "serverId" TEXT NOT NULL,
  "code" TEXT NOT NULL,
  "createdById" TEXT NOT NULL,
  "expiresAt" TIMESTAMP(3),
  "maxUses" INTEGER,
  "uses" INTEGER NOT NULL DEFAULT 0,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ServerInvite_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "ServerInvite_code_key" ON "ServerInvite"("code");
CREATE INDEX IF NOT EXISTS "ServerInvite_serverId_createdAt_idx" ON "ServerInvite"("serverId", "createdAt");
CREATE INDEX IF NOT EXISTS "ServerInvite_code_idx" ON "ServerInvite"("code");
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ServerInvite_serverId_fkey') THEN
    ALTER TABLE "ServerInvite" ADD CONSTRAINT "ServerInvite_serverId_fkey" FOREIGN KEY ("serverId") REFERENCES "Server"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ServerInvite_createdById_fkey') THEN
    ALTER TABLE "ServerInvite" ADD CONSTRAINT "ServerInvite_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

-- C4: アカウント復旧用の使い捨てトークン (短命・1回限り)。
-- userId に FK を張らない。ユーザー行が削除された後もトークン行が残る必要があり、
-- FK があればユーザー削除で連鎖削除されて復旧できなくなるため。
CREATE TABLE IF NOT EXISTS "AccountRecoveryToken" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "username" TEXT NOT NULL,
  "tokenHash" TEXT NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "usedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "AccountRecoveryToken_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "AccountRecoveryToken_tokenHash_key" ON "AccountRecoveryToken"("tokenHash");
CREATE INDEX IF NOT EXISTS "AccountRecoveryToken_userId_idx" ON "AccountRecoveryToken"("userId");
CREATE INDEX IF NOT EXISTS "AccountRecoveryToken_tokenHash_idx" ON "AccountRecoveryToken"("tokenHash");
