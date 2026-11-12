-- CreateTable
CREATE TABLE "BotToken" (
    "id" TEXT NOT NULL,
    "serverId" TEXT NOT NULL,
    "botUserId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "token" TEXT NOT NULL,
    "creatorId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BotToken_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "BotToken_botUserId_key" ON "BotToken"("botUserId");
CREATE UNIQUE INDEX "BotToken_token_key" ON "BotToken"("token");
CREATE INDEX "BotToken_serverId_idx" ON "BotToken"("serverId");

-- AddForeignKey
ALTER TABLE "BotToken" ADD CONSTRAINT "BotToken_serverId_fkey" FOREIGN KEY ("serverId") REFERENCES "Server"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "BotToken" ADD CONSTRAINT "BotToken_botUserId_fkey" FOREIGN KEY ("botUserId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "BotToken" ADD CONSTRAINT "BotToken_creatorId_fkey" FOREIGN KEY ("creatorId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
