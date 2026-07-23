-- AiKnowledge: AIメンション/AIチャンネルの「学習メモ」保存用。
-- gemma-4-31b(無料枠)が定期的に最近の投稿から要約したサイトの空気感を
-- id固定のシングルトン行にキャッシュしておく。

CREATE TABLE "AiKnowledge" (
    "id" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AiKnowledge_pkey" PRIMARY KEY ("id")
);
