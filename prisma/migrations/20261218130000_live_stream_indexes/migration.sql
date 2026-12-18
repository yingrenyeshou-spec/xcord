-- ライブ配信の高速化 (2026-12-18)。
-- アーカイブ一覧 (creatorId + status + endedAt 降順) と
-- アーカイブ照合 (status + archiveStatus) に索引を追加する。

CREATE INDEX "LiveStream_creatorId_status_endedAt_idx" ON "LiveStream"("creatorId", "status", "endedAt");
CREATE INDEX "LiveStream_status_archiveStatus_idx" ON "LiveStream"("status", "archiveStatus");
