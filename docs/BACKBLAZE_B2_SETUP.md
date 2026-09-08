# Backblaze B2 自動バックアップ設定

XCORD本体のRender Web Serviceから、PostgreSQLの変更を検知してBackblaze B2へ外部退避します。GitHub Actionsや別Cronは不要です。

## 1. Backblaze B2

1. BackblazeでB2 Cloud Storageを有効化。
2. `Buckets` から新しいバケットを作成。
3. バケットは **Private** にする。
4. バケットのS3 Endpointを控える。
   例: `https://s3.us-west-004.backblazeb2.com`
5. `App Keys` からS3互換API用のApplication Keyを作る。
6. できればXCORDバックアップ用バケットだけにアクセスできるよう制限する。

S3互換APIはAWS Signature V4を使用します。Endpointのリージョンが `B2_REGION` です。

## 2. Render Environment Variables

XCORDのWeb Serviceに次をSecretとして追加します。

```text
B2_BUCKET_NAME=xcord-db-backups
B2_KEY_ID=xxxxxxxx
B2_APPLICATION_KEY=xxxxxxxx
B2_REGION=us-west-004
B2_ENDPOINT=https://s3.us-west-004.backblazeb2.com
```

任意設定:

```text
B2_BACKUP_PREFIX=xcord
B2_BACKUP_POLL_MS=5000
B2_BACKUP_SNAPSHOT_MS=600000
B2_BACKUP_BATCH_SIZE=250
```

## 3. バックアップの仕組み

PostgreSQLの対象テーブルに `AFTER INSERT OR UPDATE OR DELETE` トリガーを付け、変更を `BackupEvent` に記録します。

Web Service内のワーカーが数秒間隔で未送信イベントをB2へアップロードし、10分ごとに全テーブルのスナップショットも作成します。

新しいテーブルを追加した場合も、ワーカー起動時に未設定トリガーを自動追加します。

## 4. 復旧

`events/` には変更履歴、`snapshots/` にはその時点のテーブル内容が保存されます。

本番DBへいきなり上書き復元するのではなく、一度空のPostgreSQLへ復元して内容を確認してから本番へ移行してください。

## 5. 注意

バックアップにはユーザー情報やDMなどのデータが含まれる可能性があります。B2バケットはPrivateにし、Application KeyもXCORDのSecretとしてだけ保存してください。

BackblazeのS3互換APIではマスターApplication Keyは利用せず、S3互換API用に作成したApplication Keyを使用します。
