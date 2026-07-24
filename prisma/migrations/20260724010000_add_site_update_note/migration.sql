-- SiteUpdateNote: サイトのアップデート内容を貯めておくキュー。
-- 管理画面から追加し、1日1回(24:00)にXcordアカウントがまとめて投稿する。

CREATE TABLE "SiteUpdateNote" (
    "id" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "postedAt" TIMESTAMP(3),
    "postId" TEXT,

    CONSTRAINT "SiteUpdateNote_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "SiteUpdateNote_postedAt_idx" ON "SiteUpdateNote"("postedAt");
