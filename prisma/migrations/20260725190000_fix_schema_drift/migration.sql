-- スキーマドリフト修正用の統合migration。
--
-- 経緯: これまで開発中に schema.prisma に直接フィールドを追加して `prisma db push`
-- （または手動SQL）だけで反映し、対応する migration ファイルを作らずに済ませていた
-- 箇所がいくつも溜まっていた。稼働中のDBには既にその変更が反映済みなので今まで
-- 誰も気づかなかったが、「まっさらなDBに `prisma migrate deploy` だけを実行する」
-- 新規デプロイでは、migration履歴だけを頼りにテーブルが作られるため、drift分が
-- まるごと欠落してしまっていた(今回の User.isPrivate 欠落エラーはその一例で、
-- 実際には他にも複数箇所で同様の欠落があった)。
--
-- このmigrationは新規デプロイと既存デプロイの両方に安全に当たるよう、
-- 全て IF NOT EXISTS / 存在チェック付きで書いている。
--   - 新規デプロイ(まっさらなDB): 欠けている分がここでまとめて作られる
--   - 既存デプロイ(稼働中のDB): 既にほぼ全て存在するため、大半はスキップされて無害

-- ---- User ----
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "isPrivate" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "isVerified" BOOLEAN NOT NULL DEFAULT false;

-- ---- Post ----
ALTER TABLE "Post" ADD COLUMN IF NOT EXISTS "quotePostId" TEXT;
ALTER TABLE "Post" ADD COLUMN IF NOT EXISTS "isAnnouncement" BOOLEAN NOT NULL DEFAULT false;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'Post_quotePostId_fkey') THEN
    ALTER TABLE "Post" ADD CONSTRAINT "Post_quotePostId_fkey"
      FOREIGN KEY ("quotePostId") REFERENCES "Post"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

-- ---- Comment ----
ALTER TABLE "Comment" ADD COLUMN IF NOT EXISTS "parentId" TEXT;

-- ---- Notification ----
ALTER TABLE "Notification" ADD COLUMN IF NOT EXISTS "serverId" TEXT;
ALTER TABLE "Notification" ADD COLUMN IF NOT EXISTS "contextLabel" TEXT;
ALTER TABLE "Notification" ADD COLUMN IF NOT EXISTS "preview" TEXT;

-- ---- Server ----
-- inviteCode は schema.prisma 上 NOT NULL + unique。新規デプロイ時点ではServerテーブルは
-- 空(migrate deploy はアプリ利用開始前に走る)なので、デフォルト値なしのNOT NULLでも安全に追加できる。
ALTER TABLE "Server" ADD COLUMN IF NOT EXISTS "inviteCode" TEXT NOT NULL;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'Server_inviteCode_key') THEN
    CREATE UNIQUE INDEX "Server_inviteCode_key" ON "Server"("inviteCode");
  END IF;
END $$;

-- ---- Role ----
ALTER TABLE "Role" ADD COLUMN IF NOT EXISTS "gradientEnabled" BOOLEAN NOT NULL DEFAULT false;

-- ---- FriendRequest ----
ALTER TABLE "FriendRequest" ADD COLUMN IF NOT EXISTS "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- ---- GroupMessage ----
ALTER TABLE "GroupMessage" ADD COLUMN IF NOT EXISTS "imageUrl" TEXT;

-- ---- Bookmark (テーブルごと欠落していた) ----
CREATE TABLE IF NOT EXISTS "Bookmark" (
    "id" TEXT NOT NULL,
    "postId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Bookmark_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "Bookmark_userId_postId_key" ON "Bookmark"("userId", "postId");
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'Bookmark_postId_fkey') THEN
    ALTER TABLE "Bookmark" ADD CONSTRAINT "Bookmark_postId_fkey"
      FOREIGN KEY ("postId") REFERENCES "Post"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'Bookmark_userId_fkey') THEN
    ALTER TABLE "Bookmark" ADD CONSTRAINT "Bookmark_userId_fkey"
      FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

-- ---- PostMention (テーブルごと欠落していた) ----
CREATE TABLE IF NOT EXISTS "PostMention" (
    "id" TEXT NOT NULL,
    "postId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PostMention_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "PostMention_postId_userId_key" ON "PostMention"("postId", "userId");
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'PostMention_postId_fkey') THEN
    ALTER TABLE "PostMention" ADD CONSTRAINT "PostMention_postId_fkey"
      FOREIGN KEY ("postId") REFERENCES "Post"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

-- ---- PinnedTag (テーブルごと欠落していた) ----
CREATE TABLE IF NOT EXISTS "PinnedTag" (
    "id" TEXT NOT NULL,
    "postId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PinnedTag_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "PinnedTag_postId_userId_key" ON "PinnedTag"("postId", "userId");
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'PinnedTag_postId_fkey') THEN
    ALTER TABLE "PinnedTag" ADD CONSTRAINT "PinnedTag_postId_fkey"
      FOREIGN KEY ("postId") REFERENCES "Post"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'PinnedTag_userId_fkey') THEN
    ALTER TABLE "PinnedTag" ADD CONSTRAINT "PinnedTag_userId_fkey"
      FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
