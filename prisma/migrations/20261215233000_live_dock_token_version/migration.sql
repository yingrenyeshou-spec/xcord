-- OBSカスタムブラウザドック用チャットURLの再発行世代。
-- 再発行時にこの値を進めることで、古いドックURLを無効化する。
ALTER TABLE "LiveStream"
  ADD COLUMN IF NOT EXISTS "dockTokenVersion" INTEGER NOT NULL DEFAULT 0;
