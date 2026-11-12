-- CreateTable
CREATE TABLE "DMRequest" (
    "id" TEXT NOT NULL,
    "fromUserId" TEXT NOT NULL,
    "toUserId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "DMRequest_pkey" PRIMARY KEY ("id")
);
-- CreateIndex
CREATE UNIQUE INDEX "DMRequest_fromUserId_toUserId_key" ON "DMRequest"("fromUserId", "toUserId");
CREATE INDEX "DMRequest_toUserId_status_idx" ON "DMRequest"("toUserId", "status");
-- AddForeignKey
ALTER TABLE "DMRequest" ADD CONSTRAINT "DMRequest_fromUserId_fkey" FOREIGN KEY ("fromUserId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "DMRequest" ADD CONSTRAINT "DMRequest_toUserId_fkey" FOREIGN KEY ("toUserId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
