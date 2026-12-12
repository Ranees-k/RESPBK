#!/usr/bin/env bash
# Creates the local Meridian database and applies migrations.
# One database, one public schema. Tenants are rows, not schemas.
set -euo pipefail
cd "$(dirname "$0")/.."

DB_NAME="${MERIDIAN_DB_NAME:-meridian}"
DB_USER="${MERIDIAN_DB_USER:-meridian}"
DB_PASSWORD="${MERIDIAN_DB_PASSWORD:-meridian}"
DB_HOST="${MERIDIAN_DB_HOST:-127.0.0.1}"
DB_PORT="${MERIDIAN_DB_PORT:-5432}"

if ! [[ "$DB_NAME" =~ ^[a-z][a-z0-9_]*$ && "$DB_USER" =~ ^[a-z][a-z0-9_]*$ ]]; then
  echo "Database name and user must be lowercase letters, digits, and underscores." >&2
  exit 1
fi

if ! command -v psql >/dev/null 2>&1; then
  echo "psql is not installed. On Ubuntu: sudo apt install postgresql" >&2
  exit 1
fi

psql_admin() {
  if sudo -u postgres psql -d postgres -tAc 'select 1' >/dev/null 2>&1; then
    sudo -u postgres psql -d postgres -v ON_ERROR_STOP=1 "$@"
  else
    psql -d postgres -v ON_ERROR_STOP=1 "$@"
  fi
}

role_exists="$(psql_admin -tAc "select 1 from pg_roles where rolname = '${DB_USER}'" | tr -d '[:space:]')"
if [[ "$role_exists" != "1" ]]; then
  psql_admin -c "create role ${DB_USER} login password '${DB_PASSWORD}'"
else
  psql_admin -c "alter role ${DB_USER} with login password '${DB_PASSWORD}'"
fi

db_exists="$(psql_admin -tAc "select 1 from pg_database where datname = '${DB_NAME}'" | tr -d '[:space:]')"
if [[ "$db_exists" != "1" ]]; then
  psql_admin -c "create database ${DB_NAME} owner ${DB_USER}"
fi

export DATABASE_URL="postgres://${DB_USER}:${DB_PASSWORD}@${DB_HOST}:${DB_PORT}/${DB_NAME}"
node scripts/migrate.mjs
echo "DATABASE_URL=${DATABASE_URL}"
