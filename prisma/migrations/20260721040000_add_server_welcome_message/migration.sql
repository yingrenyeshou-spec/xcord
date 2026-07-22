ALTER TABLE "Server" ADD COLUMN "welcomeEnabled" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Server" ADD COLUMN "welcomeChannelId" TEXT;
ALTER TABLE "Server" ADD COLUMN "welcomeMessage" TEXT;

ALTER TABLE "Server" ADD CONSTRAINT "Server_welcomeChannelId_fkey" FOREIGN KEY ("welcomeChannelId") REFERENCES "Channel"("id") ON DELETE SET NULL ON UPDATE CASCADE;
