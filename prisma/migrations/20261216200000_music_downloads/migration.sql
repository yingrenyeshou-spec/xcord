-- Amazon Music ダウンロード (2026-12-16): 保存済み曲と 1 日上限カウント。
CREATE TABLE IF NOT EXISTS "UserTrack" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "asin" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "artist" TEXT NOT NULL,
    "album" TEXT,
    "durationSec" INTEGER,
    "coverUrl" TEXT,
    "audioUrl" TEXT NOT NULL,
    "mime" TEXT,
    "sizeBytes" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "UserTrack_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "MusicDownloadLog" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "asin" TEXT NOT NULL,
    "dayKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MusicDownloadLog_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "UserTrack_userId_asin_key" ON "UserTrack"("userId", "asin");
CREATE INDEX IF NOT EXISTS "UserTrack_userId_createdAt_idx" ON "UserTrack"("userId", "createdAt");
CREATE INDEX IF NOT EXISTS "MusicDownloadLog_userId_dayKey_idx" ON "MusicDownloadLog"("userId", "dayKey");

DO $$ BEGIN
    ALTER TABLE "UserTrack" ADD CONSTRAINT "UserTrack_userId_fkey"
        FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
    ALTER TABLE "MusicDownloadLog" ADD CONSTRAINT "MusicDownloadLog_userId_fkey"
        FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
