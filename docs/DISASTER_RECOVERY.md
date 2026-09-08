# Xcord disaster recovery and security plan

## Recovery objectives

The production database is the source of truth. The target is a maximum data-loss window (RPO) of 24 hours with the daily backup job, and a recovery-time objective (RTO) of 2 hours for a restore into a new PostgreSQL instance. Tightening these targets requires a more frequent backup schedule and a paid PostgreSQL plan.

## Recommended topology

Do not create two or three independent writable databases. Independent databases do not replicate automatically and can diverge. Use one primary PostgreSQL instance for writes, Render High Availability for automatic failover when the plan supports it, and one read replica only for read scaling or operational queries. Keep the external S3/R2 backup as the independent disaster-recovery copy.

| Layer | Purpose | Failure it covers |
|---|---|---|
| Primary Postgres | All application reads and writes | Normal operation |
| Render HA | Automatic failover within the provider | Instance or host failure |
| Optional read replica | Read-only workload and validation | Primary read load |
| S3/R2 logical backups | Independent recovery source | Deletion, bad migration, provider incident |
| Monthly restore drill | Proves backups are usable | Silent backup corruption |

Render HA and read replicas are paid-plan capabilities; they are not a substitute for external backups. The external backup job in `render.yaml` runs daily at 03:00 UTC and must use a separate S3-compatible account and bucket.

## Backup retention

Enable bucket versioning and, where available, Object Lock or an equivalent deletion-protection policy. Retain daily backups for 30 days and weekly backups for 12 months. Use a separate IAM identity with only `PutObject`, `HeadObject`, and the minimum bucket-list permission needed by the job. Never reuse the application's credentials.

## Restore procedure

1. Create a new empty PostgreSQL instance; never restore over an unknown or production database.
2. Download one backup object and validate it with `pg_restore --list`.
3. Restore it into the empty instance using `pg_restore --no-owner --no-privileges`.
4. Run `prisma migrate status` and smoke-test login, posts, channel messages, reactions, and notifications.
5. Update `DATABASE_URL` only after validation, then redeploy the web service.
6. Keep the old instance and backup immutable until the application has passed the smoke test.

## Security checklist

Secrets belong only in Render Environment Variables or the backup provider's secret manager. Do not put database URLs, passwords, API keys, or generated credentials in Git. The seed script no longer prints the administrator password, and the one-time Xcord account updater requires `NEW_PASSWORD` at runtime.

Socket.IO CORS is restricted in production to `NEXTAUTH_URL` and the optional comma-separated `CORS_ALLOWED_ORIGINS`. Set `INTERNAL_API_SECRET` as a persistent Render secret rather than relying on a process-generated fallback. Rotate any credential that has appeared in old commits or logs, including the previously hardcoded Xcord password.

## Verification schedule

Run a backup job manually after setup, verify the object in the bucket, and perform a restore drill monthly. Alert on a missing backup for more than 25 hours, a failed upload, or a restore validation failure.

## Browser-session account recovery

When PostgreSQL data is lost but a user's XCORD session cookie is still present in their browser, `/recover` can detect the signed session JWT and identify the original user ID/username. The recovery flow does not attempt to recover or expose the old password: the user sets a new password while the signed cookie proves possession of the previous session.

Only information actually present in the signed session or the same browser's local account cache can be restored automatically (for example username, cached display name, and cached avatar URL). Posts, DMs, servers, memberships, reactions, and other relational data cannot be reconstructed from the session cookie itself; those require a database backup or another persisted export.

By default, `ACCOUNT_RECOVERY_ALLOW_ROLE_RESTORE` is false, so stale cookies cannot recreate administrator/verified privileges. Restore those flags only as an explicitly configured operational decision after reviewing the incident.
