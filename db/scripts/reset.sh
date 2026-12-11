#!/usr/bin/env bash
# reset.sh — drop and recreate the database, then migrate + seed it.
# ⚠️  DESTROYS ALL DATA. Dev only.
#
#   npm run db:reset            (or: bash db/scripts/reset.sh)
#
# Audit D1: this used to replay every migration with db/scripts/migrate.sh,
# which fails on an EMPTY database (036 and others assert on seeded rows that
# only exist after the seed). It now uses deploy/migrate.sh, the same script a
# deploy runs: on an empty ledger it bootstraps (migrate -> seed -> migrate)
# and records each migration in public.schema_migrations.
#
# Audit D2: refuses to run on the server (deploy/env.vps exists there) or with
# NODE_ENV=production. Override only with RESET_DESTROY_ALL_DATA=yes-i-know.
#
# Everything goes through `docker exec` into the Postgres container, like the
# API and the deploy do, so no local psql client is needed.

set -euo pipefail

PG_CONTAINER="${PG_CONTAINER:-procurement-portal-db}"
DB_USER="${DB_USER:-proc}"
DB_NAME="${DB_NAME:-procurementDB}"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"

if [ "${RESET_DESTROY_ALL_DATA:-}" != "yes-i-know" ]; then
  if [ -f "$REPO_ROOT/deploy/env.vps" ] || [ "${NODE_ENV:-}" = "production" ]; then
    echo "Refusing to reset: this looks like the server (deploy/env.vps or NODE_ENV=production)." >&2
    echo "A reset deletes every tender, bid, supplier and user. Dev machines only." >&2
    exit 2
  fi
fi

if ! docker inspect "$PG_CONTAINER" >/dev/null 2>&1; then
  echo "Container '$PG_CONTAINER' is not running. Start it first: npm run db:up" >&2
  exit 1
fi

pg_admin() {
  docker exec -i "$PG_CONTAINER" psql -U "$DB_USER" -d postgres -X -q -v ON_ERROR_STOP=1 -f -
}

echo "⚠️  Dropping database \"$DB_NAME\" in $PG_CONTAINER ..."
# The identifier MUST be quoted: unquoted, PostgreSQL folds it to lowercase and
# `DROP DATABASE procurementDB` targets a different database ("procurementdb").
# Running apps hold connections, so end them first.
pg_admin <<SQL
SELECT pg_terminate_backend(pid) FROM pg_stat_activity
 WHERE datname = '$DB_NAME' AND pid <> pg_backend_pid();
DROP DATABASE IF EXISTS "$DB_NAME";
CREATE DATABASE "$DB_NAME";
SQL

PG_CONTAINER="$PG_CONTAINER" DB_USER="$DB_USER" DB_NAME="$DB_NAME" "$REPO_ROOT/deploy/migrate.sh"

echo "✓ Reset complete: \"$DB_NAME\" is fresh, migrated and seeded."
