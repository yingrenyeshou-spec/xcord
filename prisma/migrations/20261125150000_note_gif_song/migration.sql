-- 2026-11-25 support ticket cmwvjrdik (team A): ノートに GIF + 曲を付けられるようにする。
-- Note.gifUrl (GIPHY の GIF) と Note.songId (音楽ライブラリの曲 id) を追加。
-- 既存行は NULL のまま (任意項目)。デプロイ時適用 (migrate deploy)。ローカルでは prisma generate まで実施。
ALTER TABLE "Note" ADD COLUMN "gifUrl" TEXT;
ALTER TABLE "Note" ADD COLUMN "songId" TEXT;
