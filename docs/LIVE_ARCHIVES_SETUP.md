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

## 保存場所とデータの流れ

ライブ配信を終了まで録画した MP4 は、**非公開の S3 互換バケット**に次のキーで保存されます。

```
live-archives/<creatorId>/<streamId>/<録画開始時刻(エポックms)>.mp4
```

- バケット名は `LIVE_ARCHIVE_S3_BUCKET`、リージョン/エンドポイントは上記の環境変数で決まります（R2 ならバケット直下に `live-archives/...` が並びます）。
- 録画ごとに一意なキーになり、同じ配信で録り直した場合は新しい時刻のキーへ保存されます（再配信・同時配信でも別キーなので上書きしません）。
- バケットは private のままです。視聴者のブラウザへ直接 URL を渡さず、Xcord の認証付き API（`/api/live/rooms/<streamId>/archive`）が短命の署名付き URL でストレージから読み出して中継します（HTTP Range 対応でシーク可、`?download=1` で保存）。

DB（Prisma `LiveStream`）に保存するメタデータ:

| フィールド | 内容 |
|---|---|
| `archiveEnabled` | 録画する設定か（配信開始前だけ変更可） |
| `archiveStatus` | `waiting` → `starting` → `recording` → `processing` → `ready` ／ 失敗は `failed`、保存先未設定は `unavailable`、無効・削除済みは `disabled` / `deleted` |
| `archiveEgressId` | LiveKit Egress のジョブ ID（照合・停止に使用） |
| `archiveObjectKey` | 上記のストレージキー |
| `archiveStartedAt` / `archiveReadyAt` | 録画開始・保存確定の時刻 |
| `archiveFileSizeBytes` / `archiveDurationSec` | ファイルサイズと長さ（取得できたとき） |
| `archiveError` | 失敗時の理由（UI に表示） |

## 録画の流れと取りこぼし対策

1. Prisma マイグレーションを適用する（`npx prisma migrate deploy`。Render の pre-deploy で自動実行）。
2. ルームが LIVE になると（`ingress_started` webhook、または一覧/配信画面の照合で LIVE へ昇格したとき）、Xcord が LiveKit Egress にルーム合成 MP4 録画を依頼する。DB のアドバイザリロックで、同時に検知しても二重録画にならない。
3. 配信終了時（配信者操作・`room_finished` webhook・ホスト不在の自動終了）に Egress を停止し、`processing` にする。
4. LiveKit の `egress_ended` webhook で `ready`（または `failed`）に確定する。
5. **照合 (reconcile)** が 60 秒ごとに全アーカイブを点検して取りこぼしを自動回収する。`server.js` が起動時に定期実行を開始し、`POST /api/internal/live-archives-reconcile`（`x-internal-secret: INTERNAL_API_SECRET`）を叩く。外部 cron から同じエンドポイントを叩いてもよい（冪等）。主な回収内容:
   - LIVE なのに録画が `waiting` / `unavailable` のまま → 録画開始（保存先が設定済みのとき）
   - 録画開始に失敗した（`failed`）→ 配信中なら 1 分間隔で自動再試行
   - 開始済みのまま Egress が作られなかった / Egress が消失した → 録画を録り直す（保存先に完成ファイルがあれば `ready` に確定）
   - `egress_ended` webhook を取りこぼした → LiveKit Egress の一覧と突き合わせて確定
   - 配信終了後も Egress が動き続けている → 停止要求を出して確定へ
   - 終了済みで `processing` のまま → 保存先のファイルを HEAD で確認し、あれば `ready`、無ければ一定時間後に `failed`
   - 一度も開始されず終了した配信（予約キャンセル）→ `disabled`
6. 配信者は **ライブ → アーカイブ**（`/live/archives`）で、録画中/処理中/失敗/完了の状態表示、再生、ダウンロード、削除、再試行を行える。配信ページの「配信アーカイブ」カードからも状態と再試行・再生・ダウンロードに進める。

## 運用手順

- **保存先が未設定の環境**: ライブ配信自体は動く。録画は `unavailable` になり、配信画面とアーカイブ一覧に「保存先が未設定」の案内と環境変数名の一覧が出る。設定後に同じ配信が続いていれば照合が自動で録画を開始する。終了済みの配信は録り直せない。
- **容量管理**: アーカイブ一覧に全体使用量（無料枠 10GB 目安）と自分の使用量を表示。不要なアーカイブは配信者が削除できる（ストレージのオブジェクト削除 → DB を `deleted` に）。録画・処理中の削除は不可。
- **再試行**: 配信中なら Egress を再起動。終了後は保存先にファイルが実在するかを確認し、webhook 取りこぼし等で `failed`/`processing` のまま残ったものを `ready` に復旧できる。
- **ストレージ設定を外した場合**: 削除・復旧は 503 で断り、オブジェクトを孤児にしない。保存先を設定し直せば再試行できる。
- **監視**: Render のログに `live archive reconcile: started=... finalized=...` が出る。失敗理由は各配信の `archiveError` と画面の表示で確認する。

## Database and recording flow (旧メモ)

1. Deploy the Prisma migration with `npx prisma migrate deploy`; the Render pre-deploy command already runs it.
2. When a room becomes LIVE, Xcord asks LiveKit Egress to start a room-composite MP4 recording.
3. A database advisory lock prevents duplicate recordings when the OBS webhook and room reconciliation detect LIVE at nearly the same time.
4. When the stream ends, Xcord asks Egress to stop. LiveKit's `egress_ended` webhook finalizes the archive state.
5. The owner can open **Live → アーカイブ** and watch the MP4 through Xcord's own player, download it, or delete it.
6. Playback is authorized by Xcord server-side and supports HTTP byte ranges for seeking. The bucket remains private.

Archive states include `waiting`, `starting`, `recording`, `processing`, `ready`, `unavailable`, `failed`, `disabled`, and `deleted`.

## School-PC compatibility

This design avoids requiring the YouTube website or YouTube iframe player: the video element uses Xcord's same-origin archive endpoint. It still cannot guarantee playback on every school PC. If the school network blocks the Xcord domain, the app's API route, or the media traffic itself, the archive will not play there. Do not try to evade a school's network restrictions.

## Operational notes

- Recording is enabled by default for new live rooms. The current implementation records the composite room (audio + video) as MP4.
- Archive storage is not retroactive: a stream must be recorded while it is live.
- Owner-managed deletion, retry/recovery and download are available from the archive list.
- Set provider-side budget alerts and review storage growth.
