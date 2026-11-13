-- サーバーごとのサウンドボード音声。音声ファイル自体は /api/upload 経由で保存し、ここでは URL のみを保持する。

-- CreateTable
CREATE TABLE IF NOT EXISTS "ServerSound" (
    "id" TEXT NOT NULL,
    "serverId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "audioUrl" TEXT NOT NULL,
    "emoji" TEXT,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ServerSound_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "ServerSound_serverId_idx" ON "ServerSound"("serverId");
