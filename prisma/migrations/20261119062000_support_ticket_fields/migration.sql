-- バグ報告・要望・問い合わせフォーム用フィールド + メインチャットへの報告済みマーカー
-- (2026-11-19 サポートフォームラウンド)。
-- kind: "password" (パスワード復旧・既定) | "bug" | "feature" | "inquiry"。
-- title/steps は新種別用。reportedAt は cron がチケットをメインチャットへ
-- 報告したときに設定する (未報告の抽出は status='open' AND reportedAt IS NULL)。
-- 既存行は既定値 (password / '' / '' / NULL) になるため、追加のみの安全なマイグレーション。
-- パスワード類のカラムは追加しない (SupportTicket.newPassword 問題の再発防止)。

ALTER TABLE "SupportTicket" ADD COLUMN IF NOT EXISTS "kind" TEXT NOT NULL DEFAULT 'password';
ALTER TABLE "SupportTicket" ADD COLUMN IF NOT EXISTS "title" TEXT NOT NULL DEFAULT '';
ALTER TABLE "SupportTicket" ADD COLUMN IF NOT EXISTS "steps" TEXT NOT NULL DEFAULT '';
ALTER TABLE "SupportTicket" ADD COLUMN IF NOT EXISTS "reportedAt" TIMESTAMP(3);
