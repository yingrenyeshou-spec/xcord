-- CreateTable
CREATE TABLE "DMNotifySetting" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "partnerId" TEXT NOT NULL,
    "level" TEXT NOT NULL DEFAULT 'all',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DMNotifySetting_pkey" PRIMARY KEY ("id")
);
-- CreateIndex
CREATE UNIQUE INDEX "DMNotifySetting_userId_partnerId_key" ON "DMNotifySetting"("userId", "partnerId");
-- CreateIndex
CREATE INDEX "DMNotifySetting_userId_idx" ON "DMNotifySetting"("userId");
-- AddForeignKey
ALTER TABLE "DMNotifySetting" ADD CONSTRAINT "DMNotifySetting_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "DMNotifySetting" ADD CONSTRAINT "DMNotifySetting_partnerId_fkey" FOREIGN KEY ("partnerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
