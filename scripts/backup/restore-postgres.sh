#!/usr/bin/env bash
# Restores a dump made by backup-postgres.sh into an empty database, then rebuilds the vector indexes and analyzes.
#
#   ./scripts/backup/restore-postgres.sh <dump-file> <target-database-url>
#
# The target must be empty (no tables in the public schema) unless RESTORE_FORCE=1. Never point this at production
# unless you are doing a planned recovery.
set -euo pipefail

DUMP="${1:?usage: restore-postgres.sh <dump-file> <target-database-url>}"
TARGET="${2:?usage: restore-postgres.sh <dump-file> <target-database-url>}"
JOBS="${RESTORE_JOBS:-4}"

[[ -f "$DUMP" ]] || { echo "[restore] no such file: $DUMP" >&2; exit 1; }

TABLES="$(psql "$TARGET" -At -c "select count(*) from information_schema.tables where table_schema = 'public'")"
if [[ "$TABLES" != "0" && "${RESTORE_FORCE:-0}" != "1" ]]; then
  echo "[restore] target already has $TABLES tables in public; refusing (set RESTORE_FORCE=1 to override)" >&2
  exit 1
fi

# pgvector and pg_trgm must exist before the data that uses them is loaded.
psql "$TARGET" -v ON_ERROR_STOP=1 -q -c "CREATE EXTENSION IF NOT EXISTS vector" -c "CREATE EXTENSION IF NOT EXISTS pg_trgm"

echo "[restore] loading $DUMP with $JOBS jobs"
pg_restore --no-owner --no-privileges --jobs="$JOBS" --dbname="$TARGET" "$DUMP"

# IVFFlat and HNSW indexes are cheaper to rebuild than to load, and their centroids depend on the data.
echo "[restore] rebuilding vector indexes"
psql "$TARGET" -v ON_ERROR_STOP=1 -q <<'SQL'
SELECT format('REINDEX INDEX %I.%I', n.nspname, c.relname)
FROM pg_index x
JOIN pg_class c ON c.oid = x.indexrelid
JOIN pg_am a ON a.oid = c.relam
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE a.amname IN ('ivfflat', 'hnsw')
\gexec
ANALYZE;
SQL

echo "[restore] done. Verify with: ./scripts/backup/restore-drill.sh (or compare the .counts manifest by hand)"
