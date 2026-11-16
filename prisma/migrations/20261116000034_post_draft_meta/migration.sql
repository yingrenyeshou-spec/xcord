-- PostDraft に添付メタデータ (動画のポスター等) と画像の alt テキストを保存する列を追加する。
-- 下書き復元時に動画メタ・alt が失われる問題 (日次 2026-11-16 #1) の対応。
-- 既存行は NULL のまま (復元時は空扱い) のため、追加のみの安全なマイグレーション。

ALTER TABLE "PostDraft" ADD COLUMN IF NOT EXISTS "attachmentMeta" JSONB;
ALTER TABLE "PostDraft" ADD COLUMN IF NOT EXISTS "altByUrl" JSONB;
