# Xcord Live Archives

Xcord can automatically record each live room as an MP4 using LiveKit Egress and write it to a **private, dedicated S3-compatible bucket**. The archive is not stored in the public media/ImageKit space.

## 1. Create a dedicated bucket

Create a new private bucket, for example `xcord-live-archives`, in Backblaze B2 or another S3-compatible object store.

Create a separate application key with access only to this bucket. The Egress service needs permission to upload objects. The Xcord server needs read permission to stream archives back to the owner. Do not reuse the database-backup bucket or its credentials.

## 2. Configure the application

Set these values in the production service environment (for example, Render):

| Variable | Example | Purpose |
|---|---|---|
| `LIVE_ARCHIVE_S3_BUCKET` | `xcord-live-archives` | Private archive bucket |
| `LIVE_ARCHIVE_S3_ACCESS_KEY` | secret | Bucket-scoped S3 access key |
| `LIVE_ARCHIVE_S3_SECRET` | secret | Bucket-scoped S3 secret |
| `LIVE_ARCHIVE_S3_REGION` | `us-west-004` | S3 region |
| `LIVE_ARCHIVE_S3_ENDPOINT` | `https://s3.us-west-004.backblazeb2.com` | S3-compatible endpoint |

Keep the bucket private. Do not put credentials in client-side variables such as `NEXT_PUBLIC_*`.

The LiveKit server settings are still required:

- `LIVEKIT_URL`
- `LIVEKIT_API_KEY`
- `LIVEKIT_API_SECRET`

The S3 credentials above are supplied to LiveKit Egress from the Xcord server. The server also uses them to create short-lived SigV4 download URLs.

## 3. Apply the database migration

Deploy the Prisma migration:

```bash
npx prisma migrate deploy
npx prisma generate
```

The migration adds archive status, Egress ID, storage object key, size, and timestamps to `LiveStream`.

## 4. How recording works

1. When the room becomes LIVE, Xcord asks LiveKit Egress to start a room-composite MP4 recording.
2. A database advisory lock prevents duplicate recordings when the OBS webhook and room reconciliation detect LIVE at nearly the same time.
3. When the stream ends, Xcord asks Egress to stop. LiveKit's `egress_ended` webhook finalizes the archive state.
4. The owner can open **Live → アーカイブ** and watch the MP4.
5. Video playback is authorized server-side and supports HTTP byte ranges for seeking. The bucket itself remains private.

Archive states include `waiting`, `starting`, `recording`, `processing`, `ready`, `unavailable`, `failed`, and `disabled`.

## 5. Operational notes

- Recording is enabled by default for new live rooms. The current implementation records the composite room (audio + video) as MP4.
- Archive storage is not retroactive: a stream must be recorded while it is live.
- If the archive bucket or credentials are not configured, the live broadcast still works; the room shows that recording was unavailable.
- Egress and object storage may incur usage charges. Set provider-side storage lifecycle rules, retention, and budget alerts before enabling this for a large audience.
- Deleting an archive object and adding owner-managed deletion/retention controls are follow-up work; the first release intentionally does not expose permanent public URLs.
