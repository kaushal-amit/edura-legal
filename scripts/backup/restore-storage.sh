#!/usr/bin/env bash
# Restores uploaded files from backup-storage.sh.
#   local:  ./scripts/backup/restore-storage.sh local <archive.tar.gz> [target-dir]
#   s3:     ./scripts/backup/restore-storage.sh s3 <target-bucket>
# Target defaults to STORAGE_DIR (local) or S3_BUCKET (s3). Restore into an empty folder or bucket.
set -euo pipefail

MODE="${1:?usage: restore-storage.sh local <archive> [dir] | s3 <bucket>}"
case "$MODE" in
  local)
    ARCHIVE="${2:?usage: restore-storage.sh local <archive> [dir]}"
    TARGET_DIR="${3:-${STORAGE_DIR:-./.data/files}}"
    [[ -f "$ARCHIVE" ]] || { echo "[restore] no such archive: $ARCHIVE" >&2; exit 1; }
    mkdir -p "$TARGET_DIR"
    if [[ -n "$(ls -A "$TARGET_DIR" 2>/dev/null)" && "${RESTORE_FORCE:-0}" != "1" ]]; then
      echo "[restore] $TARGET_DIR is not empty; refusing (set RESTORE_FORCE=1 to override)" >&2
      exit 1
    fi
    tar -C "$TARGET_DIR" -xzf "$ARCHIVE"
    echo "[restore] extracted $ARCHIVE into $TARGET_DIR"
    ;;
  s3)
    TARGET_BUCKET="${2:-${S3_BUCKET:?set S3_BUCKET or pass a bucket}}"
    : "${BACKUP_S3_BUCKET:?set BACKUP_S3_BUCKET (the backup bucket)}"
    ENDPOINT_ARGS=()
    if [[ -n "${S3_ENDPOINT:-}" ]]; then ENDPOINT_ARGS=(--endpoint-url "$S3_ENDPOINT"); fi
    echo "[restore] copying s3://$BACKUP_S3_BUCKET/storage/ into s3://$TARGET_BUCKET"
    aws s3 sync "s3://$BACKUP_S3_BUCKET/storage/" "s3://$TARGET_BUCKET" "${ENDPOINT_ARGS[@]}" --only-show-errors
    ;;
  *)
    echo "usage: restore-storage.sh local <archive> [dir] | s3 <bucket>" >&2
    exit 1
    ;;
esac
