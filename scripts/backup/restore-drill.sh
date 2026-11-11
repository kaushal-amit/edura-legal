#!/usr/bin/env bash
# Restore drill: restores the newest database dump into a scratch database, checks it against the .counts manifest,
# checks that pgvector works, and reports how long it took (the measured RTO for the database).
# It never touches DATABASE_URL.
#
#   ADMIN_DATABASE_URL=postgres://<role that can CREATE DATABASE>@host:5432/postgres \
#   BACKUP_DIR=/var/backups/edura ./scripts/backup/restore-drill.sh [path/to/dump]
#
# Set KEEP_DRILL_DB=1 to keep the scratch database for inspection. Exit code 0 means the drill passed.
set -euo pipefail

: "${ADMIN_DATABASE_URL:?set ADMIN_DATABASE_URL (a role that can create databases; not the app role)}"
BACKUP_DIR="${BACKUP_DIR:-./backups}"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

DUMP="${1:-$(ls -1t "$BACKUP_DIR"/postgres/edura-*.dump 2>/dev/null | head -n 1 || true)}"
[[ -n "$DUMP" && -f "$DUMP" ]] || { echo "[drill] no dump found (pass one, or set BACKUP_DIR)" >&2; exit 1; }
COUNTS="$DUMP.counts"
[[ -f "$COUNTS" ]] || { echo "[drill] missing manifest $COUNTS" >&2; exit 1; }

DRILL_DB="edura_drill_$(date -u +%Y%m%d%H%M%S)"
# Replace the database name at the end of the URL (query strings are not expected here).
BASE_URL="${ADMIN_DATABASE_URL%/*}"
DRILL_URL="$BASE_URL/$DRILL_DB"

cleanup() {
  if [[ "${KEEP_DRILL_DB:-0}" != "1" ]]; then
    psql "$ADMIN_DATABASE_URL" -q -c "DROP DATABASE IF EXISTS \"$DRILL_DB\" WITH (FORCE)" >/dev/null 2>&1 || true
  else
    echo "[drill] kept scratch database $DRILL_DB"
  fi
}
trap cleanup EXIT

START="$(date +%s)"
echo "[drill] creating $DRILL_DB"
psql "$ADMIN_DATABASE_URL" -v ON_ERROR_STOP=1 -q -c "CREATE DATABASE \"$DRILL_DB\""

echo "[drill] restoring $(basename "$DUMP")"
RESTORE_FORCE=0 bash "$HERE/restore-postgres.sh" "$DUMP" "$DRILL_URL"
RESTORED="$(date +%s)"

echo "[drill] comparing row counts with the manifest"
FAIL=0
while IFS=$'\t' read -r table expected; do
  [[ -n "$table" ]] || continue
  actual="$(psql "$DRILL_URL" -At -c "select count(*) from \"$table\"")"
  if [[ "$actual" == "$expected" ]]; then
    printf '  ok    %-14s %s\n' "$table" "$actual"
  else
    printf '  FAIL  %-14s expected %s, restored %s\n' "$table" "$expected" "$actual"
    FAIL=1
  fi
done < "$COUNTS"

echo "[drill] checking pgvector"
VEC="$(psql "$DRILL_URL" -At -c "select extversion from pg_extension where extname = 'vector'")"
[[ -n "$VEC" ]] || { echo "  FAIL  vector extension missing"; FAIL=1; }
DIST="$(psql "$DRILL_URL" -At -c "select '[1,2,3]'::vector <-> '[1,2,4]'::vector")"
echo "  ok    vector $VEC, distance smoke test $DIST"

END="$(date +%s)"
echo "[drill] restore took $((RESTORED - START))s, total drill $((END - START))s"
if [[ "$FAIL" != "0" ]]; then
  echo "[drill] FAILED"
  exit 1
fi
echo "[drill] PASSED"
