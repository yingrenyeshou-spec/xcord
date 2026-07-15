-- AlterTable
ALTER TABLE "Server"
ADD COLUMN "isPublic" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN "inviteCode" TEXT;

-- Existing servers receive stable, unique invite codes before NOT NULL is applied.
UPDATE "Server"
SET "inviteCode" = substr(md5("id" || ':' || random()::text), 1, 16)
WHERE "inviteCode" IS NULL;

ALTER TABLE "Server"
ALTER COLUMN "inviteCode" SET NOT NULL;

-- CreateIndex
CREATE UNIQUE INDEX "Server_inviteCode_key" ON "Server"("inviteCode");
