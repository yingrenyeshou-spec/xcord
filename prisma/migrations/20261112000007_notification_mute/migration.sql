-- AlterTable
ALTER TABLE "ServerMember" ADD COLUMN "muted" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "notifyLevel" TEXT NOT NULL DEFAULT 'all';
ALTER TABLE "ChannelReadState" ADD COLUMN "muted" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "notifyLevel" TEXT;
