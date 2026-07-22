-- Xcord AI機能用のカラム/テーブルを追加。
-- (schema.prismaには既に反映済みだったが、対応するマイグレーションファイルが
--  リポジトリに含まれていなかったため、本番DBに反映されていなかった)

-- User: AIボットアカウント判定用フラグ
ALTER TABLE "User" ADD COLUMN "isBot" BOOLEAN NOT NULL DEFAULT false;

-- Post: 検出言語のキャッシュ(翻訳ボタンの要否判定に使用)
ALTER TABLE "Post" ADD COLUMN "detectedLang" TEXT;

-- Server: AIチャンネル機能の設定
ALTER TABLE "Server" ADD COLUMN "aiEnabled" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Server" ADD COLUMN "aiAutoReplyAll" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Server" ADD COLUMN "aiProvider" TEXT NOT NULL DEFAULT 'openrouter';
ALTER TABLE "Server" ADD COLUMN "aiChannelId" TEXT;

ALTER TABLE "Server"
  ADD CONSTRAINT "Server_aiChannelId_fkey"
  FOREIGN KEY ("aiChannelId") REFERENCES "Channel"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;

-- PostTranslation: AI翻訳結果のキャッシュ
CREATE TABLE "PostTranslation" (
    "id" TEXT NOT NULL,
    "postId" TEXT NOT NULL,
    "lang" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PostTranslation_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "PostTranslation_postId_lang_key" ON "PostTranslation"("postId", "lang");

ALTER TABLE "PostTranslation"
  ADD CONSTRAINT "PostTranslation_postId_fkey"
  FOREIGN KEY ("postId") REFERENCES "Post"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

-- PostAiSummary: AI要約結果のキャッシュ
CREATE TABLE "PostAiSummary" (
    "id" TEXT NOT NULL,
    "postId" TEXT NOT NULL,
    "summary" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PostAiSummary_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "PostAiSummary_postId_key" ON "PostAiSummary"("postId");

ALTER TABLE "PostAiSummary"
  ADD CONSTRAINT "PostAiSummary_postId_fkey"
  FOREIGN KEY ("postId") REFERENCES "Post"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
