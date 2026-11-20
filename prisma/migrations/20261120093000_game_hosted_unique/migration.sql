-- 2026-11-20 07:41 連続スイープ (通知) #18: game_hosted 通知の重複排除を原子化する。
-- findFirst → createMany は並走すると両方とも重複行を作るため、
-- game_hosted に限り (recipientId, type, entityId) の部分ユニークインデックスを張る。
-- (type, entityId) だけでは受信者ごとの複数行 (正規の配信) と衝突するため recipientId を含める。
-- Prisma のスキーマでは部分ユニークインデックスを表現できないため、この生 SQL のみで管理する。
-- 既存の重複行があれば最古の 1 行だけ残して消してから作成する
-- (entityId が NULL の行はユニーク判定の対象外のため触らない)。
DELETE FROM "Notification" n
WHERE n."type" = 'game_hosted'
  AND EXISTS (
    SELECT 1 FROM "Notification" d
    WHERE d."type" = 'game_hosted'
      AND d."recipientId" = n."recipientId"
      AND d."entityId" = n."entityId"
      AND (d."createdAt", d."id") < (n."createdAt", n."id")
  );

CREATE UNIQUE INDEX "Notification_game_hosted_unique"
  ON "Notification" ("recipientId", "type", "entityId")
  WHERE "type" = 'game_hosted';
