-- BeReal 風の自作絵文字 (RealMoji) (2026-12-16)
ALTER TABLE "BdrReaction" ADD COLUMN "imageUrl" TEXT;
CREATE TABLE "BdrRealmoji" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "emoji" VARCHAR(16) NOT NULL,
    "imageUrl" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "BdrRealmoji_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "BdrRealmoji_userId_emoji_key" ON "BdrRealmoji"("userId", "emoji");
ALTER TABLE "BdrRealmoji" ADD CONSTRAINT "BdrRealmoji_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
