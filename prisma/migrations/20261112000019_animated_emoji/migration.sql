-- AlterTable
ALTER TABLE "ServerEmoji" ADD COLUMN "animated" BOOLEAN NOT NULL DEFAULT false;
-- Backfill: GIF URLs are animated emojis.
UPDATE "ServerEmoji" SET "animated" = true WHERE "imageUrl" ILIKE '%.gif%' OR "imageUrl" ILIKE '%.gif?%';
