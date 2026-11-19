-- 2026-11-20 03:41 連続スイープ (投稿API・予約投稿・投票)。
-- #8: PollVote の unique を [pollId, userId] から [pollId, userId, optionId] に変える。
--   複数選択の投票で2つ目以降の選択肢が unique 違反で捨てられていた。
-- #13: ScheduledPost に quoteMode 列を追加する。
--   予約した「画像のみ引用」が公開時に通常引用に戻っていた。
--
-- 注意 (PollVote の制約名): 旧マイグレーション 20260720120000 は三つ組の
-- unique index "PollVote_pollId_userId_optionId_key" を作っており、その後の
-- スキーマ変更に対応するマイグレーションが無いため、実 DB の状態が
-- [pollId, userId] 制約か三つ組 index かは環境で異なる。両方の状態で
-- 適用できるよう、DROP は IF EXISTS、三つ組の追加は存在チェック付きで書く。
-- 既存データは旧 unique 下では重複があり得ないため、移行で競合は起きない。
ALTER TABLE "PollVote" DROP CONSTRAINT IF EXISTS "PollVote_pollId_userId_key";
DROP INDEX IF EXISTS "PollVote_pollId_userId_key";
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'PollVote_pollId_userId_optionId_key'
  ) THEN
    ALTER TABLE "PollVote" ADD CONSTRAINT "PollVote_pollId_userId_optionId_key" UNIQUE ("pollId", "userId", "optionId");
  END IF;
END $$;

ALTER TABLE "ScheduledPost" ADD COLUMN "quoteMode" TEXT NOT NULL DEFAULT 'normal';
