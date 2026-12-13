-- 2026-12-13 連続スイープ 1941 #17: スーパーリアクション日次上限の使用台帳。
-- 現存行数で数えると「付ける→外す」で上限を繰り返し使えたため、
-- 作成のたびに台帳へ1行残し、解除しても戻らないようにする。
CREATE TABLE "SuperReactionUsage" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "surface" TEXT NOT NULL,
    "targetId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SuperReactionUsage_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "SuperReactionUsage_userId_createdAt_idx" ON "SuperReactionUsage"("userId", "createdAt");

ALTER TABLE "SuperReactionUsage" ADD CONSTRAINT "SuperReactionUsage_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
