#!/usr/bin/env bash
# NEXORA PostgreSQL backup (v0.6.0 item 18).
#
#   DATABASE_URL=postgresql://... ./scripts/backup-db.sh [output-dir]
#
# Creates <output-dir>/nexora-YYYYmmdd-HHMMSS.dump (pg_dump custom
# format, compressed, restorable with scripts/restore-db.sh).
# Use a DIRECT (non-pooled) connection string: pg_dump through a
# transaction pooler (PgBouncer/Neon -pooler host) is unreliable.
#
# Optional S3 upload: set BACKUP_S3_URI=s3://bucket/prefix and have
# the AWS CLI configured (env credentials / IAM role). Without it the
# dump stays local and the script says so.
set -euo pipefail

: "${DATABASE_URL:?DATABASE_URL is required (direct, non-pooled connection string)}"
OUT_DIR="${1:-${BACKUP_DIR:-./backups}}"
mkdir -p "$OUT_DIR"
STAMP="$(date -u +%Y%m%d-%H%M%S)"
FILE="$OUT_DIR/nexora-$STAMP.dump"

case "$DATABASE_URL" in
  *-pooler*)
    echo "WARNING: DATABASE_URL looks pooled (-pooler host)." >&2
    echo "pg_dump needs a DIRECT connection; use DIRECT_URL instead." >&2
    ;;
esac

echo "Dumping database to $FILE ..."
# --no-owner/--no-privileges: restorable into a fresh DB/role (e.g. a
# new Neon branch) without the original role existing there.
pg_dump --format=custom --compress=9 --no-owner --no-privileges \
  --file="$FILE" "$DATABASE_URL"

SIZE="$(du -h "$FILE" | cut -f1)"
echo "Backup written: $FILE ($SIZE)"

if [ -n "${BACKUP_S3_URI:-}" ]; then
  command -v aws >/dev/null 2>&1 || {
    echo "ERROR: BACKUP_S3_URI is set but the AWS CLI is not installed." >&2
    exit 1
  }
  DEST="${BACKUP_S3_URI%/}/$(basename "$FILE")"
  echo "Uploading to $DEST ..."
  aws s3 cp "$FILE" "$DEST"
  echo "Uploaded: $DEST"
else
  echo "BACKUP_S3_URI not set: dump kept locally only."
  echo "Copy it off this machine — a backup on the same disk is not a backup."
fi
