-- 2026-11-21 B2 日次スイープ#1: 管理者からの全体通知 (announcement) のオプトアウト用カラム。
-- User.notifyAnnouncement Boolean @default(true)。既定ON（既存ユーザー全員に通知が届く従来挙動を維持）。
-- OFF のユーザーは /api/admin/broadcast の配信対象から除外される。
ALTER TABLE "User" ADD COLUMN "notifyAnnouncement" BOOLEAN NOT NULL DEFAULT true;
