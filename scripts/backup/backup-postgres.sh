#!/usr/bin/env bash
# Logical backup of the Edura database: pg_dump custom format, a readability check, and a row-count manifest that
# the restore drill compares against. Optionally copies the dump and manifest to S3.
#
#   DATABASE_URL=postgres://... BACKUP_DIR=/var/backups/edura ./scripts/backup/backup-postgres.sh
#
# Environment:
#   DATABASE_URL            required. Use a read-only role if you have one (pg_dump only reads).
#   BACKUP_DIR              local folder (default ./backups)
#   BACKUP_RETAIN_DAYS      local retention in days (default 14)
#   BACKUP_S3_BUCKET        optional bucket for off-host copies
#   S3_ENDPOINT             optional S3-compatible endpoint (MinIO, R2); omit for AWS
#
# Needs pg_dump, pg_restore and psql of PostgreSQL 16 or newer (the server is pg16). Dumps are NOT encrypted by this
# script. Encrypt the bucket (SSE-KMS) and keep MASTER_KEY_HEX in a separate secret store: without it, the encrypted
# file contents in the dump cannot be read.
set -euo pipefail

: "${DATABASE_URL:?set DATABASE_URL}"
BACKUP_DIR="${BACKUP_DIR:-./backups}"
RETAIN_DAYS="${BACKUP_RETAIN_DAYS:-14}"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
DEST="$BACKUP_DIR/postgres"
DUMP="$DEST/edura-$STAMP.dump"
COUNTS="$DUMP.counts"

mkdir -p "$DEST"
echo "[backup] dumping database to $DUMP"
pg_dump --format=custom --compress=6 --no-owner --no-privileges --file="$DUMP" "$DATABASE_URL"

# The archive must be readable end to end before we call it a backup.
pg_restore --list "$DUMP" > /dev/null
echo "[backup] archive lists $(pg_restore --list "$DUMP" | grep -c '; TABLE DATA') table data entries"

# Row counts for the tables that matter most. Each line is "table<TAB>count". Tables missing from an older schema are
# skipped by to_regclass, so the manifest stays valid across migrations.
psql "$DATABASE_URL" -At -v ON_ERROR_STOP=1 -F $'\t' > "$COUNTS" <<'SQL'
SELECT t.name, COALESCE(
  (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from %I', t.name), false, true, '')))[1]::text::bigint,
  0)
FROM (VALUES ('workspaces'), ('users'), ('projects'), ('files'), ('chunks'), ('threads'), ('messages'),
             ('grids'), ('documents'), ('contracts'), ('audit_events')) AS t(name)
WHERE to_regclass(format('public.%I', t.name)) IS NOT NULL
ORDER BY 1;
SQL
echo "[backup] manifest: $(wc -l < "$COUNTS") tables counted"

if [[ -n "${BACKUP_S3_BUCKET:-}" ]]; then
  ENDPOINT_ARGS=()
  if [[ -n "${S3_ENDPOINT:-}" ]]; then ENDPOINT_ARGS=(--endpoint-url "$S3_ENDPOINT"); fi
  echo "[backup] copying to s3://$BACKUP_S3_BUCKET/postgres/"
  aws s3 cp "$DUMP" "s3://$BACKUP_S3_BUCKET/postgres/" "${ENDPOINT_ARGS[@]}" --only-show-errors
  aws s3 cp "$COUNTS" "s3://$BACKUP_S3_BUCKET/postgres/" "${ENDPOINT_ARGS[@]}" --only-show-errors
fi

find "$DEST" -name 'edura-*.dump*' -mtime +"$RETAIN_DAYS" -print -delete || true
echo "[backup] done: $DUMP"
