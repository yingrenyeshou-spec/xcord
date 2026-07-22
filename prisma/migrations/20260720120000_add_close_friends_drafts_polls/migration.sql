-- 親しい友達 / 下書き / 投票 / 画像のみ引用 (2026-07 追加機能)

-- Post に公開範囲と引用モードを追加
ALTER TABLE "Post" ADD COLUMN "visibility" TEXT NOT NULL DEFAULT 'public';
ALTER TABLE "Post" ADD COLUMN "quoteMode"  TEXT NOT NULL DEFAULT 'normal';
CREATE INDEX "Post_visibility_idx" ON "Post"("visibility");

-- 親しい友達
CREATE TABLE "CloseFriend" (
    "id"        TEXT NOT NULL,
    "ownerId"   TEXT NOT NULL,
    "targetId"  TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CloseFriend_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "CloseFriend_ownerId_targetId_key" ON "CloseFriend"("ownerId","targetId");
CREATE INDEX "CloseFriend_ownerId_idx"  ON "CloseFriend"("ownerId");
CREATE INDEX "CloseFriend_targetId_idx" ON "CloseFriend"("targetId");
ALTER TABLE "CloseFriend" ADD CONSTRAINT "CloseFriend_ownerId_fkey"  FOREIGN KEY ("ownerId")  REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CloseFriend" ADD CONSTRAINT "CloseFriend_targetId_fkey" FOREIGN KEY ("targetId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- 下書き
CREATE TABLE "PostDraft" (
    "id"          TEXT NOT NULL,
    "userId"      TEXT NOT NULL,
    "content"     TEXT NOT NULL DEFAULT '',
    "images"      TEXT[] DEFAULT ARRAY[]::TEXT[],
    "visibility"  TEXT NOT NULL DEFAULT 'public',
    "quotePostId" TEXT,
    "quoteMode"   TEXT NOT NULL DEFAULT 'normal',
    "replyToId"   TEXT,
    "pollDraft"   JSONB,
    "isAuto"      BOOLEAN NOT NULL DEFAULT false,
    "updatedAt"   TIMESTAMP(3) NOT NULL,
    "createdAt"   TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PostDraft_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "PostDraft_userId_updatedAt_idx" ON "PostDraft"("userId","updatedAt");
ALTER TABLE "PostDraft" ADD CONSTRAINT "PostDraft_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- 投票
CREATE TABLE "Poll" (
    "id"          TEXT NOT NULL,
    "postId"      TEXT NOT NULL,
    "question"    TEXT NOT NULL DEFAULT '',
    "multiSelect" BOOLEAN NOT NULL DEFAULT false,
    "closesAt"    TIMESTAMP(3) NOT NULL,
    "createdAt"   TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Poll_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "Poll_postId_key" ON "Poll"("postId");
CREATE INDEX "Poll_closesAt_idx"   ON "Poll"("closesAt");
ALTER TABLE "Poll" ADD CONSTRAINT "Poll_postId_fkey" FOREIGN KEY ("postId") REFERENCES "Post"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "PollOption" (
    "id"       TEXT NOT NULL,
    "pollId"   TEXT NOT NULL,
    "label"    TEXT NOT NULL,
    "position" INTEGER NOT NULL DEFAULT 0,
    CONSTRAINT "PollOption_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "PollOption_pollId_idx" ON "PollOption"("pollId");
ALTER TABLE "PollOption" ADD CONSTRAINT "PollOption_pollId_fkey" FOREIGN KEY ("pollId") REFERENCES "Poll"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "PollVote" (
    "id"        TEXT NOT NULL,
    "pollId"    TEXT NOT NULL,
    "optionId"  TEXT NOT NULL,
    "userId"    TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PollVote_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "PollVote_pollId_userId_optionId_key" ON "PollVote"("pollId","userId","optionId");
CREATE INDEX "PollVote_pollId_idx" ON "PollVote"("pollId");
CREATE INDEX "PollVote_userId_idx" ON "PollVote"("userId");
ALTER TABLE "PollVote" ADD CONSTRAINT "PollVote_pollId_fkey"   FOREIGN KEY ("pollId")   REFERENCES "Poll"("id")       ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PollVote" ADD CONSTRAINT "PollVote_optionId_fkey" FOREIGN KEY ("optionId") REFERENCES "PollOption"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PollVote" ADD CONSTRAINT "PollVote_userId_fkey"   FOREIGN KEY ("userId")   REFERENCES "User"("id")       ON DELETE CASCADE ON UPDATE CASCADE;
