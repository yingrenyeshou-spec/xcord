# PostgreSQL external backups

このジョブは、Render Postgresの`public`スキーマをPostgreSQL custom formatでダンプし、S3互換オブジェクトストレージへアップロードします。RenderのDB障害・削除・設定ミスとは別の場所にバックアップを保持することが目的です。

## Required environment variables

`DATABASE_URL`, `AWS_REGION`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `S3_BUCKET_NAME`をRender Cron JobのSecret Environment Variablesとして設定します。`S3_ENDPOINT_URL`を設定すれば、Amazon S3以外のS3互換ストレージ（例: Cloudflare R2）も利用できます。バケットはアプリDBとは別のアカウントまたは別リージョンに置き、バージョニングとObject Lock（可能な場合）を有効にしてください。

`S3_PREFIX`は任意で、既定値は`postgresql/socialhub`です。バックアップ用のIAMユーザーには、対象バケットの`PutObject`, `GetObject`, `HeadObject`, `ListBucket`だけを許可し、アプリ本体の認証情報とは分離してください。

## Restore drill

バックアップの存在確認だけでは不十分です。少なくとも月1回、バックアップを一時的な空DBへ復元して検証します。

```bash
pg_restore \
  --dbname="$RESTORE_DATABASE_URL" \
  --verbose \
  --no-owner \
  --no-privileges \
  --format=custom \
  socialhub-YYYYMMDDTHHMMSSZ.dump
```

復元後は、`prisma migrate status`、管理者ログイン、投稿・チャンネルメッセージの読み書きを確認します。復元先は空のDBを使用し、本番DBへ直接`--clean`で復元しないでください。

## Retention

S3バケット側で、直近30日の日次バックアップ、12か月の週次バックアップ、可能なら削除保護を設定します。バックアップジョブが失敗した場合に気づけるよう、Render Cron Jobの通知または外部監視を設定します。
