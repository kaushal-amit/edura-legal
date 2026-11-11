# Restore drill

A backup that has never been restored is a hope, not a backup. Run this drill every month, and after any change to the
database schema, the storage driver or the encryption setup.

## What the drill proves

1. The newest dump in `BACKUP_DIR/postgres` (or the copy in S3) reads end to end.
2. It restores into an empty database with the `vector` and `pg_trgm` extensions.
3. The row counts for the main tables match the manifest written at backup time.
4. pgvector answers a distance query, so the vector indexes can be rebuilt.
5. The time it took is recorded as the measured restore time (the RTO for the database).

The drill does **not** check that the files in object storage match the database. Run the storage restore into a
scratch bucket or folder at the same time, and compare object counts with `aws s3 ls --recursive`, or with the tar
listing for local storage.

## Schedule

| Task | When | Command |
|---|---|---|
| Database dump | Every 6 hours, plus before each release | `scripts/backup/backup-postgres.sh` |
| Storage mirror (S3) or archive (local) | Daily, in the same window as the dump | `scripts/backup/backup-storage.sh` |
| Restore drill | First Monday of each month | `scripts/backup/restore-drill.sh` |

Targets to set once measured (fill in after the first drill):

| Measure | Target | Last measured |
|---|---|---|
| RPO (data loss window) | 6 hours for the database, 24 hours for files | not yet measured |
| RTO (time to a working system) | 2 hours | not yet measured |

## Procedure

### 1. Backup

```bash
export DATABASE_URL=postgres://...          # read access is enough for pg_dump
export BACKUP_DIR=/var/backups/edura
export BACKUP_S3_BUCKET=edura-backups        # optional, off-host copy
export S3_ENDPOINT=                          # optional, for S3-compatible storage
./scripts/backup/backup-postgres.sh
STORAGE_DRIVER=s3 S3_BUCKET=edura-files BACKUP_S3_BUCKET=edura-files-backup ./scripts/backup/backup-storage.sh
```

### 2. Drill

```bash
export ADMIN_DATABASE_URL=postgres://admin@host:5432/postgres   # may create databases; never the app role
export BACKUP_DIR=/var/backups/edura
./scripts/backup/restore-drill.sh                                # newest dump, or pass a path
```

A passing drill ends with `[drill] PASSED`. Record the date and the restore time in the table above.

### 3. Real restore (incident)

1. Stop the API, worker and collab services, so nothing writes during the restore.
2. Create an empty database on the target server, and point `TARGET` at it:
   ```bash
   ./scripts/backup/restore-postgres.sh /var/backups/edura/postgres/edura-<stamp>.dump "$TARGET"
   ```
3. Restore files: `./scripts/backup/restore-storage.sh local <archive>` or `./scripts/backup/restore-storage.sh s3 <bucket>`.
4. Set `DATABASE_URL` to the restored database, then start the services. Run the readiness check:
   `curl -fsS https://<host>/api/health/ready`.
5. Check the audit log for the last hour before the incident. Writes after the dump time are lost.

## Keys

- **`MASTER_KEY_HEX` is required to read stored data.** It wraps the per-workspace data keys. Keep a copy in a secret
  store separate from the database backups (for example a sealed copy in a different cloud account). A database
  restore without the matching key leaves files and encrypted fields unreadable.
- Customer-managed keys (KMS or Vault Transit) hold their own copies. Include them in the recovery runbook.

## Known limits

- `pg_dump` is a logical backup. Point-in-time recovery needs WAL archiving (pgBackRest or WAL-G), which is not set up
  here. Add it when the RPO target is below six hours.
- The drill restores into the same Postgres major version (16). Upgrade the drill's `pg_restore` client first if the
  server changes.
- Object-storage restores copy objects; they do not preserve the database's `files` rows. Restore both or neither.
