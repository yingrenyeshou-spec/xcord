-- P-D2: スマブラオンライン試合の永続化 (デプロイ・スリープでのサーバー再起動で
-- 対戦中の試合が途中で終わらないようにする)。
-- code: 試合ID (6文字コード)。data: 試合のシリアライズ可能スナップショット
-- (state + メタ情報) を JSONB で保存。status: "fighting" | "paused"。
-- 終了した試合は行を削除する (結果は GameResult に残る)。
CREATE TABLE "FighterMatchSnapshot" (
  "code" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "data" JSONB NOT NULL,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "FighterMatchSnapshot_pkey" PRIMARY KEY ("code")
);
CREATE INDEX "FighterMatchSnapshot_updatedAt_idx" ON "FighterMatchSnapshot"("updatedAt");
