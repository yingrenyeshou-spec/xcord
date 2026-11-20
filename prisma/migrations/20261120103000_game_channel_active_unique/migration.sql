-- 2026-11-20 日次 #2: game:create の進行中判定レースを原子化する。
-- findFirst → create は並走すると同一チャンネルに 2 本のゲームができる。
-- 進行中ステータスの (channelId) 部分ユニークインデックスで DB 側で防ぐ。
-- Prisma のスキーマでは部分ユニークインデックスを表現できないため、この生 SQL のみで管理する
-- (20261120093000_game_hosted_unique と同じ方針)。
-- 既に重複している進行中ゲームがあれば、最新の 1 本だけ残して残りを cancelled にしてから作成する。
UPDATE "Game" g
SET status = 'cancelled', "stepEndsAt" = NULL
WHERE g.status IN ('lobby', 'prompt', 'drawing', 'guessing', 'reveal')
  AND EXISTS (
    SELECT 1 FROM "Game" d
    WHERE d."channelId" = g."channelId"
      AND d.status IN ('lobby', 'prompt', 'drawing', 'guessing', 'reveal')
      AND (d."createdAt", d.id) > (g."createdAt", g.id)
  );

CREATE UNIQUE INDEX IF NOT EXISTS "Game_channelId_active_unique"
  ON "Game" ("channelId")
  WHERE status IN ('lobby', 'prompt', 'drawing', 'guessing', 'reveal');
