-- ライブチャットのスローモード (秒, 0=オフ) (2026-12-16)
ALTER TABLE "LiveStream" ADD COLUMN "chatSlowModeSec" INTEGER NOT NULL DEFAULT 0;
