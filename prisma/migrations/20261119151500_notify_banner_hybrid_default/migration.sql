-- ハイブリッドモードを既定にし、既存ユーザー全員をハイブリッドへ移行する
-- （2026-11-19 ユーザー要望：今のユーザー全員をハイブリッドモードに。
-- 明示的に discord / x を選んでいたユーザーも全員 hybrid になる）。
ALTER TABLE "User" ALTER COLUMN "uiMode" SET DEFAULT 'hybrid';
UPDATE "User" SET "uiMode" = 'hybrid';

-- 通知バナーの表示設定（既定ON）。新規ユーザー・既存ユーザーとも true。
-- 追加時点で全行が DEFAULT true になるため、既存ユーザーへの backfill は不要。
-- OFF にしたい場合は設定画面（通知タブ）から変更でき、以後はその値が維持される。
ALTER TABLE "User" ADD COLUMN "notifyBanner" BOOLEAN NOT NULL DEFAULT true;
