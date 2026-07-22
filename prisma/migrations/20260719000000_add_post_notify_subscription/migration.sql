-- CreateTable
CREATE TABLE "PostNotifySubscription" (
    "id" TEXT NOT NULL,
    "subscriberId" TEXT NOT NULL,
    "targetId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PostNotifySubscription_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PostNotifySubscription_subscriberId_targetId_key" ON "PostNotifySubscription"("subscriberId", "targetId");

-- AddForeignKey
ALTER TABLE "PostNotifySubscription" ADD CONSTRAINT "PostNotifySubscription_subscriberId_fkey" FOREIGN KEY ("subscriberId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PostNotifySubscription" ADD CONSTRAINT "PostNotifySubscription_targetId_fkey" FOREIGN KEY ("targetId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
