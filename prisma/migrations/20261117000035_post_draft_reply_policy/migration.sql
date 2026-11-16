-- PostDraft に返信ポリシーとセンシティブ設定を保存する列を追加する。
-- 下書き復元時に返信ポリシー・センシティブが失われる問題 (19:41 #4) の対応。
-- 既存行は既定値 (everyone / false) になるため、追加のみの安全なマイグレーション。

ALTER TABLE "PostDraft" ADD COLUMN IF NOT EXISTS "replyPolicy" TEXT NOT NULL DEFAULT 'everyone';
ALTER TABLE "PostDraft" ADD COLUMN IF NOT EXISTS "isSensitive" BOOLEAN NOT NULL DEFAULT false;
