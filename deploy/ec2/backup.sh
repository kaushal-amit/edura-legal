#!/usr/bin/env bash
# Nightly database backup for the single-instance EC2 deployment. Wraps scripts/backup/backup-postgres.sh with the
# settings from deploy/ec2/.env and uploads to BACKUP_S3_BUCKET (instance role needs s3:PutObject on that bucket).
#
# Install the cron job once (03:15 UTC every night):
#   ( crontab -l 2>/dev/null; echo "15 3 * * * cd $HOME/edura && bash deploy/ec2/backup.sh >> /var/backups/edura/backup.log 2>&1" ) | crontab -
#
# Uploaded files already live in S3 (turn on S3 Versioning for point-in-time recovery of files). Also add an EBS
# snapshot policy (Data Lifecycle Manager) for the instance volume. Rehearse a restore: scripts/backup/RESTORE-DRILL.md
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$ROOT"
set -a; . deploy/ec2/.env; set +a
export BACKUP_DIR="${BACKUP_DIR:-/var/backups/edura}" BACKUP_RETAIN_DAYS="${BACKUP_RETAIN_DAYS:-14}"
export S3_ENDPOINT=""   # AWS S3: no custom endpoint for the backup upload
echo "[$(date -u +%FT%TZ)] backup starting"
bash scripts/backup/backup-postgres.sh
echo "[$(date -u +%FT%TZ)] backup finished"
