-- A creator must not have two active streams even when requests race.
CREATE UNIQUE INDEX "LiveStream_one_active_per_creator"
ON "LiveStream" ("creatorId")
WHERE "status" IN ('starting', 'live');
