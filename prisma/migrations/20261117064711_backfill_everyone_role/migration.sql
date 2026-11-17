-- @everyone ロールのバックフィル (日次 2026-11-17 #3)。
-- 各サーバーの @everyone ロール (isEveryone = true) について、そのサーバーの
-- 全メンバーに ServerMemberRole 行が無ければ挿入する。権限判定は割当ロールしか
-- 見ないため、付与されていないと @everyone の権限が誰にも適用されない。
-- id は TEXT 型で DB 既定値が無いため gen_random_uuid() で生成する。
INSERT INTO "ServerMemberRole" ("id", "serverMemberId", "roleId", "createdAt")
SELECT gen_random_uuid()::text, sm."id", r."id", NOW()
FROM "ServerMember" sm
JOIN "Role" r ON r."serverId" = sm."serverId" AND r."isEveryone" = true
WHERE NOT EXISTS (
  SELECT 1 FROM "ServerMemberRole" smr
  WHERE smr."serverMemberId" = sm."id" AND smr."roleId" = r."id"
);
