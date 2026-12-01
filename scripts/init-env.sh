#!/usr/bin/env bash
# Creates .env from .env.example with freshly generated random secrets.
# Refuses to overwrite an existing .env. Secrets are never printed.
set -euo pipefail
cd "$(dirname "$0")/.."

if [ -e .env ]; then
  echo ".env already exists, not overwriting." >&2
  exit 1
fi

rand() { openssl rand -hex "$1"; }
postgres_admin_pw=$(rand 16)
migrator_pw=$(rand 16)
app_pw=$(rand 16)
redis_pw=$(rand 16)
jwt=$(rand 32)
admin_pw=$(rand 12)

umask 077
sed \
  -e "s|^POSTGRES_ADMIN_PASSWORD=.*|POSTGRES_ADMIN_PASSWORD=${postgres_admin_pw}|" \
  -e "s|^MIGRATOR_DB_PASSWORD=.*|MIGRATOR_DB_PASSWORD=${migrator_pw}|" \
  -e "s|^APP_DB_PASSWORD=.*|APP_DB_PASSWORD=${app_pw}|" \
  -e "s|^REDIS_PASSWORD=.*|REDIS_PASSWORD=${redis_pw}|" \
  -e "s|^DATABASE_URL=.*|DATABASE_URL=postgresql://app:${app_pw}@127.0.0.1:15432/monet|" \
  -e "s|^MIGRATE_DATABASE_URL=.*|MIGRATE_DATABASE_URL=postgresql://migrator:${migrator_pw}@127.0.0.1:15432/monet|" \
  -e "s|^REDIS_URL=.*|REDIS_URL=redis://:${redis_pw}@127.0.0.1:16379|" \
  -e "s|^JWT_SECRET=.*|JWT_SECRET=${jwt}|" \
  -e "s|^ADMIN_PASSWORD=.*|ADMIN_PASSWORD=${admin_pw}|" \
  .env.example > .env

echo "Created .env (permissions 600)."
echo "First admin credentials: ADMIN_EMAIL and ADMIN_PASSWORD in .env (remove them after first start)."
