# Xcord Live Archives

Xcord records a live room as an MP4 with LiveKit Egress and stores it in a **private S3-compatible bucket**. Playback stays inside Xcord: the browser requests the authenticated Xcord archive API, which streams the object with HTTP byte-range support. The browser does not need a YouTube player or a public storage URL.

## Recommended provider: Cloudflare R2

R2 is a good fit when viewers need to play archives from Xcord itself, including on networks where YouTube embeds may be blocked. R2 implements the S3 API, so the existing LiveKit Egress and Xcord SigV4 playback code can use it by changing environment values only.

Create a **private Standard bucket** and an R2 S3 API token with Object Read & Write permissions scoped to that bucket. Do not enable public access and do not reuse the database-backup bucket.

| Render environment variable | R2 value |
|---|---|
| `LIVE_ARCHIVE_S3_BUCKET` | Your private bucket name, e.g. `xcord-live-archives` |
| `LIVE_ARCHIVE_S3_ACCESS_KEY` | R2 Access Key ID |
| `LIVE_ARCHIVE_S3_SECRET` | R2 Secret Access Key |
| `LIVE_ARCHIVE_S3_REGION` | `auto` |
| `LIVE_ARCHIVE_S3_ENDPOINT` | `https://<ACCOUNT_ID>.r2.cloudflarestorage.com` |

Replace `<ACCOUNT_ID>` with the Cloudflare account ID. Keep the endpoint as the account-level S3 endpoint; the bucket name is supplied separately.

## Cost and capacity

R2 is not unlimited-free storage. The monthly free tier includes 10 GB-month of Standard storage, 1 million Class A operations, 10 million Class B operations, and internet egress at no charge. Above the free storage tier, Standard storage is billed by average GB-month.

As of December 17, 2026, Standard storage is $0.015 per GB-month. Cloudflare announced that new pay-as-you-go subscriptions started on or after January 1, 2027 will use $0.0185 per GB-month. Approximate storage-only examples, excluding tax and request charges:

| Average stored | Current rate | New-subscription rate from Jan 1, 2027 |
|---:|---:|---:|
| 100 GB | about $1.35/month | about $1.67/month |
| 500 GB | about $7.35/month | about $9.07/month |
| 1 TB (1,024 GB) | about $15.21/month | about $18.76/month |

The free allowance is deducted before these estimates. R2 does not charge internet egress, which is useful for repeated archive playback. Set a Cloudflare billing alert and monitor total stored GB-month; the free tier is a starting allowance, not a hard storage cap.

## Alternative: Backblaze B2

B2 is also supported by the same S3-compatible implementation. Its endpoint and region must match the bucket's region. Use a separate private archive bucket and a bucket-scoped application key. Do not reuse `xcord-db-backups` or its credentials.

## Required Render settings

The Render Blueprint now declares all five `LIVE_ARCHIVE_S3_*` variables. After deploying the Blueprint, fill them in under **Render → Service → Environment**. The values are secrets except the bucket name, region, and endpoint. Never commit access keys or place them in `NEXT_PUBLIC_*` variables.

The LiveKit server settings are also required:

- `LIVEKIT_URL`
- `LIVEKIT_API_KEY`
- `LIVEKIT_API_SECRET`

## Database and recording flow

1. Deploy the Prisma migration with `npx prisma migrate deploy`; the Render pre-deploy command already runs it.
2. When a room becomes LIVE, Xcord asks LiveKit Egress to start a room-composite MP4 recording.
3. A database advisory lock prevents duplicate recordings when the OBS webhook and room reconciliation detect LIVE at nearly the same time.
4. When the stream ends, Xcord asks Egress to stop. LiveKit's `egress_ended` webhook finalizes the archive state.
5. The owner can open **Live → アーカイブ** and watch the MP4 through Xcord's own player.
6. Playback is authorized by Xcord server-side and supports HTTP byte ranges for seeking. The bucket remains private.

Archive states include `waiting`, `starting`, `recording`, `processing`, `ready`, `unavailable`, `failed`, and `disabled`.

## School-PC compatibility

This design avoids requiring the YouTube website or YouTube iframe player: the video element uses Xcord's same-origin archive endpoint. It still cannot guarantee playback on every school PC. If the school network blocks the Xcord domain, the app's API route, or the media traffic itself, the archive will not play there. Do not try to evade a school's network restrictions.

## Operational notes

- Recording is enabled by default for new live rooms. The current implementation records the composite room (audio + video) as MP4.
- Archive storage is not retroactive: a stream must be recorded while it is live.
- If the archive bucket or credentials are not configured, the live broadcast still works; the room shows that recording was unavailable.
- Set provider-side budget alerts and review storage growth. The current release does not provide owner-managed deletion or retention controls.
