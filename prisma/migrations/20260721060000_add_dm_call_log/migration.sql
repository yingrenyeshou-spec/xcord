-- CreateTable
-- schema.prisma に DMCallLog モデルは存在していたが、対応するマイグレーションが
-- 作成されておらず DB に実テーブルが無かった(DM 通話開始 API が失敗していた原因)。
CREATE TABLE "DMCallLog" (
    "id" TEXT NOT NULL,
    "fromId" TEXT NOT NULL,
    "toId" TEXT NOT NULL,
    "video" BOOLEAN NOT NULL DEFAULT false,
    "status" TEXT NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "answeredAt" TIMESTAMP(3),
    "endedAt" TIMESTAMP(3),
    "durationSec" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "DMCallLog_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "DMCallLog_fromId_startedAt_idx" ON "DMCallLog"("fromId", "startedAt");

-- CreateIndex
CREATE INDEX "DMCallLog_toId_startedAt_idx" ON "DMCallLog"("toId", "startedAt");

-- AddForeignKey
ALTER TABLE "DMCallLog" ADD CONSTRAINT "DMCallLog_fromId_fkey" FOREIGN KEY ("fromId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DMCallLog" ADD CONSTRAINT "DMCallLog_toId_fkey" FOREIGN KEY ("toId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
