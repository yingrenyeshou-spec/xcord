# Xcord Live Archives

Xcord can automatically record each live room as an MP4 using LiveKit Egress and write it to a **private, dedicated S3-compatible bucket**. The archive is not stored in the public media/ImageKit space.

## 1. Storage provider choice

The archive code uses the S3-compatible API, so the provider can be changed through environment variables; a provider-specific rewrite is not required.

| Provider | Free storage | Delivery / cost note | Fit |
|---|---:|---|---|
| Oracle Cloud Object Storage | 20 GB Always Free total across storage tiers | Up to 10 TB/month outbound transfer is listed in Oracle Always Free. Put playback files in Standard tier; Infrequent Access / Archive are not suitable for immediate playback. | Best free-capacity trial |
| Cloudflare R2 | 10 GB-month | Internet egress is free. Standard storage above the free tier is billed per GB-month. | Better when archives are watched often or storage grows |
| Backblaze B2 | 10 GB | Low storage price; free egress allowance is based on average stored data, then egress is charged. | Good low-cost storage option |

Always verify current limits and billing in the provider dashboard before enabling production storage. Free quotas can change and are not unlimited.

### Oracle Cloud Object Storage settings

For an Oracle S3-compatible endpoint:

- Create a **private Standard-tier** bucket.
- Create a Customer Secret Key and use its Access Key / Secret Key pair.
- Use the region identifier shown for the tenancy's home region.
- Use path-style access (already enabled by Xcord / LiveKit).
- Endpoint format: `https://<namespace>.compat.objectstorage.<region>.oci.customer-oci.com`
- Set `LIVE_ARCHIVE_S3_REGION` to the same OCI region identifier (for example, `ap-tokyo-1` if that is the bucket's region).

Oracle's Always Free allowance is 20 GB total across Object Storage tiers and 50,000 Object Storage API requests per month. For immediately playable videos, keep them in Standard tier; moving them to an archive tier would require a restore process before playback. Oracle also lists up to 10 TB/month of Always Free outbound data transfer.

### Cloudflare R2 settings

For an R2 bucket:

- Create a private bucket.
- Create an R2 API token / S3 access key pair scoped to that bucket.
- Set `LIVE_ARCHIVE_S3_REGION=auto`.
- Set `LIVE_ARCHIVE_S3_ENDPOINT=https://<account-id>.r2.cloudflarestorage.com`.

R2 currently includes 10 GB-month of Standard storage, 1 million Class A requests, 10 million Class B requests, and free Internet egress each month. Storage above the free allowance is billed; egress remains free.

### Backblaze B2 settings

For B2, create a private bucket and an application key scoped only to that bucket. Example values:

- `LIVE_ARCHIVE_S3_REGION=us-west-004`
- `LIVE_ARCHIVE_S3_ENDPOINT=https://s3.us-west-004.backblazeb2.com`

Do not reuse the database-backup bucket or its credentials.

## 2. Configure the application

Set these values in the production service environment (for example, Render):

| Variable | Example | Purpose |
|---|---|---|
| `LIVE_ARCHIVE_S3_BUCKET` | `xcord-live-archives` | Private archive bucket |
| `LIVE_ARCHIVE_S3_ACCESS_KEY` | secret | Provider access key |
| `LIVE_ARCHIVE_S3_SECRET` | secret | Provider secret key |
| `LIVE_ARCHIVE_S3_REGION` | provider-specific | S3 region (OCI region / `auto` for R2 / B2 region) |
| `LIVE_ARCHIVE_S3_ENDPOINT` | provider-specific HTTPS endpoint | S3-compatible endpoint |

The five storage variables are declared in `render.yaml` with `sync: false`. After applying the Blueprint, enter their actual values in **Render Dashboard → Service → Environment**. The credentials must remain server-side and must never use a `NEXT_PUBLIC_*` prefix.

For the optional Cloudflare Worker delivery path, also set `LIVE_ARCHIVE_EDGE_SECRET` in Render. Use a long random value and enter the exact same value as the Worker secret. Leave it unset if you are not deploying the Worker.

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

## 4. How recording and playback work

1. When the room becomes LIVE, Xcord asks LiveKit Egress to start a room-composite MP4 recording.
2. A database advisory lock prevents duplicate recordings when the OBS webhook and room reconciliation detect LIVE at nearly the same time.
3. When the stream ends, Xcord asks Egress to stop. LiveKit's `egress_ended` webhook finalizes the archive state.
4. The owner can open **Live → アーカイブ** and watch the MP4.
5. The authenticated Xcord API checks permission and proxies HTTP byte-range requests. The bucket remains private.

Archive states include `waiting`, `starting`, `recording`, `processing`, `ready`, `unavailable`, `failed`, and `disabled`.

## 5. Important: school-PC compatibility and bandwidth

The current player requests the archive from Xcord's own API URL. That is useful for restricted networks because the browser does not need to access YouTube or an object-storage hostname directly. It is **not** a guarantee that every school network will allow Xcord; the school's filtering policy still decides that.

The default Next.js API route still supports direct same-origin proxy playback, but that sends every video byte through Render. Render's Hobby workspace includes 5 GB of outbound bandwidth per month; traffic above the allowance can suspend Free services if no payment method is attached. A larger bucket alone does not solve this.

This PR also adds an optional Cloudflare Worker edge path:

1. Attach the Xcord custom domain to Cloudflare DNS with proxying enabled.
2. Set the Worker route to `xcord.example.com/api/live/rooms/*/archive`.
3. Set Worker secrets `XCORD_ORIGIN_URL` (the direct Render service URL, not the public custom domain) and `LIVE_ARCHIVE_EDGE_SECRET`.
4. Set the same long random `LIVE_ARCHIVE_EDGE_SECRET` in Render and the Worker. The new `/archive/sign` endpoint accepts requests only from a caller that knows this secret and also has a valid Xcord session with permission to view that archive.
5. Deploy the Worker:
   ```bash
   cd workers/live-archive-edge
   npx wrangler secret put XCORD_ORIGIN_URL
   npx wrangler secret put LIVE_ARCHIVE_EDGE_SECRET
   npx wrangler deploy
   ```
   Enter the direct Render service URL (for example, `https://socialhub-web-xxxx.onrender.com`) for `XCORD_ORIGIN_URL`, not the public custom domain. The Worker forwards the session cookie to Render for authorization, obtains a 60-second signed object URL, fetches the requested byte range from storage, and streams the bytes back from the Xcord URL.

With this route active, the browser still uses only the Xcord archive URL, while the large MP4 response bypasses Render. The object bucket remains private and signed URLs are never sent to the browser. A custom domain managed by Cloudflare is required; the default `onrender.com` hostname cannot be routed through this Worker.

Do not solve this by extracting MP4s from YouTube. YouTube's API policies prohibit API clients from downloading, importing, backing up, caching, or storing copies of YouTube audiovisual content without prior written approval. The supported YouTube approach is to use the official embedded player; that will not work in a school network that blocks YouTube. YouTube can be an optional external destination, not the source of Xcord's own media files.

## 6. Operational notes

- Recording is enabled by default for new live rooms. The current implementation records the composite room (audio + video) as MP4.
- Archive storage is not retroactive: a stream must be recorded while it is live.
- If the archive bucket or credentials are not configured, the live broadcast still works; the room shows that recording was unavailable.
- Egress and object storage may incur usage charges. Set provider-side storage lifecycle rules, retention, and budget alerts before enabling this for a large audience.
- Deleting an archive object and adding owner-managed deletion/retention controls are follow-up work; the first release intentionally does not expose permanent public URLs.
