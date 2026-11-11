#!/usr/bin/env bash
# Backs up uploaded files, which the database does not hold. Take it in the same window as the database dump.
#   STORAGE_DRIVER=local  archives STORAGE_DIR (default ./.data/files) into BACKUP_DIR/storage
#   STORAGE_DRIVER=s3     mirrors S3_BUCKET into BACKUP_S3_BUCKET (no --delete, so removed files stay in the backup)
#
#   STORAGE_DRIVER=s3 S3_BUCKET=edura-files BACKUP_S3_BUCKET=edura-files-backup ./scripts/backup/backup-storage.sh
#
# Enable versioning on the backup bucket. Object storage replication to a second region is the stronger option.
set -euo pipefail

BACKUP_DIR="${BACKUP_DIR:-./backups}"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
DRIVER="${STORAGE_DRIVER:-local}"

case "$DRIVER" in
  local)
    SRC="${STORAGE_DIR:-./.data/files}"
    [[ -d "$SRC" ]] || { echo "[storage] $SRC does not exist" >&2; exit 1; }
    DEST="$BACKUP_DIR/storage"
    mkdir -p "$DEST"
    OUT="$DEST/files-$STAMP.tar.gz"
    tar -C "$SRC" -czf "$OUT" .
    echo "[storage] wrote $OUT ($(du -h "$OUT" | cut -f1))"
    ;;
  s3)
    : "${S3_BUCKET:?set S3_BUCKET}"
    : "${BACKUP_S3_BUCKET:?set BACKUP_S3_BUCKET}"
    ENDPOINT_ARGS=()
    if [[ -n "${S3_ENDPOINT:-}" ]]; then ENDPOINT_ARGS=(--endpoint-url "$S3_ENDPOINT"); fi
    echo "[storage] mirroring s3://$S3_BUCKET to s3://$BACKUP_S3_BUCKET/storage/"
    aws s3 sync "s3://$S3_BUCKET" "s3://$BACKUP_S3_BUCKET/storage/" "${ENDPOINT_ARGS[@]}" --only-show-errors
    ;;
  *)
    echo "[storage] unknown STORAGE_DRIVER=$DRIVER" >&2
    exit 1
    ;;
esac
echo "[storage] done"
