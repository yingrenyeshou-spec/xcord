#!/usr/bin/env bash
set -Eeuo pipefail

: "${DATABASE_URL:?DATABASE_URL is required}"
: "${S3_BUCKET_NAME:?S3_BUCKET_NAME is required}"
: "${AWS_REGION:?AWS_REGION is required}"
: "${AWS_ACCESS_KEY_ID:?AWS_ACCESS_KEY_ID is required}"
: "${AWS_SECRET_ACCESS_KEY:?AWS_SECRET_ACCESS_KEY is required}"

BACKUP_PREFIX="${S3_PREFIX:-postgresql/socialhub}"
TIMESTAMP="$(date -u +%Y%m%dT%H%M%SZ)"
BACKUP_DIR="$(mktemp -d)"
BACKUP_FILE="${BACKUP_DIR}/socialhub-${TIMESTAMP}.dump"
OBJECT_KEY="${BACKUP_PREFIX%/}/socialhub-${TIMESTAMP}.dump"

cleanup() {
  rm -rf "$BACKUP_DIR"
}
trap cleanup EXIT

# Custom format supports pg_restore validation and parallel restore.
pg_dump \
  --dbname="$DATABASE_URL" \
  --schema=public \
  --format=custom \
  --no-owner \
  --no-privileges \
  --file="$BACKUP_FILE"

pg_restore --list "$BACKUP_FILE" >/dev/null

AWS_ARGS=(--region "$AWS_REGION")
if [[ -n "${S3_ENDPOINT_URL:-}" ]]; then
  AWS_ARGS+=(--endpoint-url "$S3_ENDPOINT_URL")
fi

S3_UPLOAD_ARGS=(--only-show-errors)
if [[ "${S3_SERVER_SIDE_ENCRYPTION:-}" == "AES256" ]]; then
  S3_UPLOAD_ARGS+=(--sse AES256)
fi

aws "${AWS_ARGS[@]}" s3 cp "$BACKUP_FILE" "s3://${S3_BUCKET_NAME}/${OBJECT_KEY}" "${S3_UPLOAD_ARGS[@]}"

aws "${AWS_ARGS[@]}" s3api head-object \
  --bucket "$S3_BUCKET_NAME" \
  --key "$OBJECT_KEY" \
  --query '{key:Key,size:ContentLength,etag:ETag}' \
  --output json

printf '[backup] uploaded s3://%s/%s\n' "$S3_BUCKET_NAME" "$OBJECT_KEY"
