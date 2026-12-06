-- 2026-12-06 日次スイープ #2: DM申請の却下時刻を記録する。
-- DMRequest.declinedAt: 却下後24hの再申請クールダウンに使う
-- （友達申請の rejected + resolvedAt と同じ流儀）。
ALTER TABLE "DMRequest" ADD COLUMN "declinedAt" TIMESTAMP(3);
