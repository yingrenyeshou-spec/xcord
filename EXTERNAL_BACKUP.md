# XCORD: Cloudflare R2 automatic external backup

This implementation does not require GitHub Actions or a separate scheduler.

## How it works

1. PostgreSQL triggers record every INSERT/UPDATE/DELETE into `BackupEvent`.
2. The Render web process runs a single-worker advisory-lock loop.
3. Pending changes are compressed and uploaded to a **private** Cloudflare R2 bucket.
4. On startup, and then every 10 minutes after changes, XCORD uploads a table-by-table baseline snapshot.
5. Event records contain a stable event id so a restore script can de-duplicate a re-upload caused by a worker crash between R2 upload and the DB acknowledgement.

## Render environment variables

Set these on the XCORD Web Service (or another Render service that runs the same code):

- `CLOUDFLARE_ACCOUNT_ID`
- `R2_BUCKET_NAME`
- `R2_ACCESS_KEY_ID`
- `R2_SECRET_ACCESS_KEY`
- optionally `R2_ENDPOINT`, `R2_BACKUP_PREFIX`, `R2_BACKUP_POLL_MS`, `R2_BACKUP_SNAPSHOT_MS`

Run the normal Prisma migration during deploy (`npm run db:migrate`) so the triggers exist before application traffic starts.

## Cloudflare R2

Create a private bucket, then create an R2 API token limited to that bucket with Object Read & Write. Do not enable public access for the backup bucket.

For long-term storage control, use an R2 lifecycle rule to expire old event/snapshot objects after the retention period you choose.

## Recovery

Do not delete the backup objects when the database is deleted. Restore the latest baseline snapshot for every table first, then replay event objects in chronological order, de-duplicating by event id.

XCORD includes an idempotent startup restore script at `scripts/restoreFromB2.js`. Set `XCORD_AUTO_RESTORE=true` on the Render Web Service and keep the B2 variables unchanged. On a newly created database, the normal `start` command runs migrations, restores the newest per-table snapshots, replays newer events, and writes a marker so later restarts do not restore repeatedly.

The restore brings back users, password hashes, application data, and `LoginSession` rows when those rows exist in the backup. Keep the same `NEXTAUTH_SECRET` in Render. Existing browser cookies can remain valid only when the cookie, secret, and restored session data all match; no secure system can silently recreate a user's login without credentials if the cookie or session is missing. Users may therefore need to sign in once after a full database replacement.

This is an application-level logical backup, not PostgreSQL WAL/PITR. It is designed specifically to preserve XCORD data outside Render and to continue working even when the application itself is redeployed.


## DB内バックアップキューの保持
送信済みのBackupEventは1時間後にRender側DBから自動削除し、外部B2のイベントファイルは保持します。`B2_BACKUP_EVENT_RETENTION_MS` と `B2_BACKUP_CLEANUP_MS` で調整できます。
