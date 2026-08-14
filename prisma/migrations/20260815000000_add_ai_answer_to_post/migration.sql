-- AI Studioから投稿された回答の全文を、短い投稿ヘッダーとは別に保存する。
ALTER TABLE "Post" ADD COLUMN IF NOT EXISTS "aiAnswer" TEXT;
