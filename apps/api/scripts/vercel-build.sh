#!/usr/bin/env bash
# Vercel build for the NEXORA API (apps/api).
#
# This lives in a script because Vercel rejects buildCommand values
# longer than 256 characters; vercel.json therefore just runs
# `bash scripts/vercel-build.sh` (no executable bit required).
#
# Behaviour (unchanged from the previous inline buildCommand):
#   1. Generate the Prisma client.
#   2. When a direct (unpooled) database URL is available, apply
#      migrations and run the demo seed against it. Migrations must
#      not go through the Neon pooler, hence DATABASE_URL is
#      overridden with DATABASE_URL_UNPOOLED / DIRECT_URL for the
#      migrate command only. The seed itself is a no-op unless
#      SEED_DEMO=true.
#   3. Build the Nest application (dist/).
set -euo pipefail

npx prisma generate

if [ -n "${DATABASE_URL_UNPOOLED:-}" ]; then
  DATABASE_URL="$DATABASE_URL_UNPOOLED" npx prisma migrate deploy
  npx prisma db seed
elif [ -n "${DIRECT_URL:-}" ]; then
  DATABASE_URL="$DIRECT_URL" npx prisma migrate deploy
  npx prisma db seed
else
  echo "WARNING: no DATABASE_URL_UNPOOLED/DIRECT_URL - skipping migrate and seed"
fi

npm run build
