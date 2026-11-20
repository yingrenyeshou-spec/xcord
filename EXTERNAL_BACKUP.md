# XCORD: Backblaze B2 automatic external backup

This implementation does not require GitHub Actions or a separate scheduler.

## How it works

1. PostgreSQL triggers record every INSERT/UPDATE/DELETE into `BackupEvent`.
2. The Render web process runs a single-worker advisory-lock loop.
3. Pending changes are compressed and uploaded to a **private** Backblaze B2 bucket.
4. On startup, and then every 10 minutes after changes, XCORD uploads a table-by-table baseline snapshot.
5. Event records contain a stable event id so a restore script can de-duplicate a re-upload caused by a worker crash between B2 upload and the DB acknowledgement.

## Render environment variables

Set these on the XCORD Web Service (or another Render service that runs the same code):

- `B2_BUCKET_NAME`
- `B2_ENDPOINT`
- `B2_REGION`
- `B2_KEY_ID`
- `B2_APPLICATION_KEY`
- optionally `B2_BACKUP_PREFIX`, `B2_BACKUP_POLL_MS`, `B2_BACKUP_SNAPSHOT_MS`
- optionally `B2_RESTORE_SNAPSHOT_CUTOFF` (snapshot selection cutoff; normally auto-derived, see below)

Run the normal Prisma migration during deploy (`npm run db:migrate`) so the triggers exist before application traffic starts.

## Backblaze B2

Create a private bucket, then create a B2 application key limited to that bucket with read & write access. Do not enable public access for the backup bucket.

For long-term storage control, use a B2 lifecycle rule to expire old event/snapshot objects after the retention period you choose.

## Recovery

Do not delete the backup objects when the database is deleted. Restore the latest baseline snapshot for every table first, then replay event objects in chronological order, de-duplicating by event id.

XCORD includes an idempotent startup restore script at `scripts/restoreFromB2.js`. Set `XCORD_AUTO_RESTORE=true` on the Render Web Service and keep the B2 variables unchanged. On a newly created database, the normal `start` command runs migrations, restores the newest per-table snapshots, replays newer events, and writes a marker so later restarts do not restore repeatedly.

Restore details (2026-11-20):
- Events are replayed **oldest first (chronological)**. This guarantees the final state equals applying all changes in the order they happened. (Before 2026-11-20 the replay was newest-first for budget reasons, which left stale content and resurrected deleted posts.)
- Snapshot selection cutoff is **auto-derived** from the first applied migration timestamp (roughly when this database was created), so snapshots written by the new database's own worker are excluded. Set `B2_RESTORE_SNAPSHOT_CUTOFF` only to override it.
- Failure handling: if the database is **fresh** (no restore marker and no posts) and the restore fails, the script exits non-zero and the `start` command stops — the server will not open with an unrestored database. If the database already has data, a restore failure is best-effort (exit 0) and the server starts; `bootRecovery` retries the restore every 15 minutes. A budget stop is never a failure: it resumes from the saved frontier the next day. `XCORD_RESTORE_STRICT=true` (or `npm run restore:strict`) makes any failure fatal, for manual disaster-recovery runs.

The restore brings back users, password hashes, application data, and `LoginSession` rows when those rows exist in the backup. Keep the same `NEXTAUTH_SECRET` in Render. Existing browser cookies can remain valid only when the cookie, secret, and restored session data all match; no secure system can silently recreate a user's login without credentials if the cookie or session is missing. Users may therefore need to sign in once after a full database replacement.

This is an application-level logical backup, not PostgreSQL WAL/PITR. It is designed specifically to preserve XCORD data outside Render and to continue working even when the application itself is redeployed.


## DB内バックアップキューの保持
送信済みのBackupEventは1時間後にRender側DBから自動削除し、外部B2のイベントファイルは保持します。`B2_BACKUP_EVENT_RETENTION_MS` と `B2_BACKUP_CLEANUP_MS` で調整できます。
