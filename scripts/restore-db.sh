#!/usr/bin/env bash
# NEXORA PostgreSQL restore (v0.6.0 item 18). DESTRUCTIVE.
#
#   DATABASE_URL=postgresql://... ./scripts/restore-db.sh <dump-file>
#
# Restores a scripts/backup-db.sh dump with pg_restore --clean, i.e.
# existing objects in the target database are dropped and recreated.
# Guards:
#   - refuses to run without an explicit typed confirmation
#     (or RESTORE_CONFIRM=yes for scripted disaster recovery);
#   - use a DIRECT (non-pooled) connection string.
# Restore into a FRESH database/branch first and verify before ever
# pointing production at it. See docs/DEPLOY.md (Backups).
set -euo pipefail

: "${DATABASE_URL:?DATABASE_URL is required (direct, non-pooled connection string)}"
FILE="${1:?usage: restore-db.sh <dump-file>}"
[ -f "$FILE" ] || { echo "ERROR: dump file not found: $FILE" >&2; exit 1; }

# Show only host/db, never credentials.
TARGET="$(printf '%s' "$DATABASE_URL" | sed -E 's#^[^@]*@##; s#\?.*$##')"
echo "About to restore $FILE"
echo "Target database: $TARGET"
echo "This DROPS and recreates existing objects in that database."

if [ "${RESTORE_CONFIRM:-}" != "yes" ]; then
  printf 'Type RESTORE to continue: '
  read -r ANSWER
  [ "$ANSWER" = "RESTORE" ] || { echo "Aborted."; exit 1; }
fi

pg_restore --clean --if-exists --no-owner --no-privileges \
  --dbname="$DATABASE_URL" "$FILE"

echo "Restore complete. Verify before use:"
echo "  psql \"\$DATABASE_URL\" -c 'SELECT count(*) FROM \"Organization\";'"
echo "  curl https://<api>/api/health   # after pointing the API at it"
