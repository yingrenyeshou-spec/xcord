-- AlterTable
ALTER TABLE "Channel" ADD COLUMN     "isPrivate" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "ChannelRoleAccess" (
    "id" TEXT NOT NULL,
    "channelId" TEXT NOT NULL,
    "roleId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ChannelRoleAccess_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ChannelMemberAccess" (
    "id" TEXT NOT NULL,
    "channelId" TEXT NOT NULL,
    "serverMemberId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ChannelMemberAccess_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ChannelRoleAccess_channelId_roleId_key" ON "ChannelRoleAccess"("channelId", "roleId");

-- CreateIndex
CREATE UNIQUE INDEX "ChannelMemberAccess_channelId_serverMemberId_key" ON "ChannelMemberAccess"("channelId", "serverMemberId");

-- AddForeignKey
ALTER TABLE "ChannelRoleAccess" ADD CONSTRAINT "ChannelRoleAccess_channelId_fkey" FOREIGN KEY ("channelId") REFERENCES "Channel"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChannelRoleAccess" ADD CONSTRAINT "ChannelRoleAccess_roleId_fkey" FOREIGN KEY ("roleId") REFERENCES "Role"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChannelMemberAccess" ADD CONSTRAINT "ChannelMemberAccess_channelId_fkey" FOREIGN KEY ("channelId") REFERENCES "Channel"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChannelMemberAccess" ADD CONSTRAINT "ChannelMemberAccess_serverMemberId_fkey" FOREIGN KEY ("serverMemberId") REFERENCES "ServerMember"("id") ON DELETE CASCADE ON UPDATE CASCADE;
