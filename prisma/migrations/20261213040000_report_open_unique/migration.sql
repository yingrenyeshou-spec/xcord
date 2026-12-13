-- 2026-12-13 連続スイープ 0341 #20: 同一通報者・同一対象の対応中 (open)
-- 通報は1件だけにする部分ユニークインデックスを追加する。
-- 従来は API の findFirst チェックだけだったため、同時通報 (2タブ等) で
-- 両方がチェックを通過して重複行が作られていた。
-- コード側 (src/app/api/reports/route.ts) は P2002 を捕捉して既存の
-- 重複チェックと同じ alreadyReported 応答を返すため、このマイグレーション
-- 未適用でも通報自体は止まらない (重複防止が効かないだけ)。
-- 適用方法: `npx prisma migrate deploy` (Render のデプロイ時)。
-- コード側は同バッチで一緒に送ること。

-- 既存の重複 open 行があるとインデックス作成が失敗するため、先に整理する。
-- 同一 (reporterId, targetType, targetId) の open 行は最古の1件
-- (createdAt 昇順、同点は id 昇順) を残し、残りを削除する。
-- dismissed / removed 行は対象外 (再通報を妨げないため)。
DELETE FROM "Report"
WHERE "id" IN (
    SELECT "id" FROM (
        SELECT
            "id",
            ROW_NUMBER() OVER (
                PARTITION BY "reporterId", "targetType", "targetId"
                ORDER BY "createdAt" ASC, "id" ASC
            ) AS rn
        FROM "Report"
        WHERE "status" = 'open'
    ) AS dup
    WHERE dup.rn > 1
);

-- CreateIndex (部分ユニーク: open の行だけが対象)
CREATE UNIQUE INDEX IF NOT EXISTS "Report_open_reporter_target_key"
    ON "Report"("reporterId", "targetType", "targetId")
    WHERE "status" = 'open';
