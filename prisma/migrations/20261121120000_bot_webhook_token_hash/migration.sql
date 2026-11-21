-- 2026-11-21 Bot / Webhook トークンのハッシュ化 (連続スイープ 09:41 #2)。
-- token (平文) を tokenHash (SHA-256 hex) に置き換える。既存のトークンは
-- pgcrypto の digest() でハッシュ化して引き継ぐため、発行済みの Bot /
-- Webhook URL はそのまま使える (平文を知っている人だけが引き続き使える)。
-- 作成時の平文は API レスポンスで1回だけ返し、DB には二度と置かない。
CREATE EXTENSION IF NOT EXISTS pgcrypto;

ALTER TABLE "BotToken" ADD COLUMN "tokenHash" TEXT;
ALTER TABLE "Webhook" ADD COLUMN "tokenHash" TEXT;

UPDATE "BotToken" SET "tokenHash" = encode(digest("token", 'sha256'), 'hex') WHERE "token" IS NOT NULL;
UPDATE "Webhook" SET "tokenHash" = encode(digest("token", 'sha256'), 'hex') WHERE "token" IS NOT NULL;

ALTER TABLE "BotToken" ALTER COLUMN "tokenHash" SET NOT NULL;
ALTER TABLE "Webhook" ALTER COLUMN "tokenHash" SET NOT NULL;

CREATE UNIQUE INDEX "BotToken_tokenHash_key" ON "BotToken"("tokenHash");
CREATE UNIQUE INDEX "Webhook_tokenHash_key" ON "Webhook"("tokenHash");

ALTER TABLE "BotToken" DROP COLUMN "token";
ALTER TABLE "Webhook" DROP COLUMN "token";
