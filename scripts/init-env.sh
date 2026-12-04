#!/usr/bin/env bash
# Creates .env from .env.example (or an OMV/Tailscale .env with --omv) with freshly generated random secrets.
# Refuses to overwrite an existing target file. Secrets are never printed.
set -euo pipefail

repo_root=$(cd "$(dirname "$0")/.." && pwd)
caller_pwd=$PWD

mode="local"
target=".env"
image_tag="stable"
domain="monet.your-tailnet.ts.net"
ts_hostname="monet"

usage() {
  cat <<'EOF'
Usage: scripts/init-env.sh [--omv] [--tag <tag>] [--domain <host>] [--hostname <name>] [--output <file>]

Options:
  --omv              Generate an OMV / Tailscale+Caddy .env for monet.yaml
                     (COOKIE_SECURE=true, MONET_IMAGE_TAG, no local 127.0.0.1 *_URL vars).
  --tag <tag>        Set MONET_IMAGE_TAG in --omv mode (default: stable; use dev for main builds).
  --domain <host>    Set MONET_DOMAIN in --omv mode (default: monet.your-tailnet.ts.net).
  --hostname <name>  Set TS_HOSTNAME in --omv mode (default: monet).
  --output <file>    Write to a custom file path instead of .env (must not already exist).
  -h, --help         Show this help message.
EOF
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --omv)
      mode="omv"
      shift
      ;;
    --tag)
      [ "$#" -ge 2 ] || { echo "Missing value for --tag" >&2; exit 1; }
      image_tag=$2
      shift 2
      ;;
    --domain)
      [ "$#" -ge 2 ] || { echo "Missing value for --domain" >&2; exit 1; }
      domain=$2
      shift 2
      ;;
    --hostname)
      [ "$#" -ge 2 ] || { echo "Missing value for --hostname" >&2; exit 1; }
      ts_hostname=$2
      shift 2
      ;;
    --output)
      [ "$#" -ge 2 ] || { echo "Missing value for --output" >&2; exit 1; }
      target=$2
      shift 2
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      usage >&2
      exit 1
      ;;
  esac
done

case "$target" in
  /*) target_path=$target ;;
  *) target_path="$caller_pwd/$target" ;;
esac

if [ -e "$target_path" ]; then
  echo "$target_path already exists, not overwriting." >&2
  exit 1
fi

rand() { openssl rand -hex "$1"; }
postgres_admin_pw=$(rand 16)
migrator_pw=$(rand 16)
app_pw=$(rand 16)
redis_pw=$(rand 16)
jwt=$(rand 32)
admin_pw=$(rand 12)
backup_passphrase=$(rand 32)

umask 077
if [ "$mode" = "local" ]; then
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
    "$repo_root/.env.example" > "$target_path"

  echo "Created $target (permissions 600)."
  echo "First admin credentials: ADMIN_EMAIL and ADMIN_PASSWORD in $target (remove them after first start)."
else
  cat <<EOF > "$target_path"
# OMV / Tailscale+Caddy environment for monet.yaml. NEVER commit this file.
# monet.yaml builds DATABASE_URL and REDIS_URL inside the api container from the passwords below.

# --- Domain & Tailscale ---
# Full hostname served by Caddy (automatically sets WEB_ORIGIN=https://<MONET_DOMAIN>).
MONET_DOMAIN=${domain}
# Optional Tailscale node name (defaults to monet; change for staging stacks).
TS_HOSTNAME=${ts_hostname}
TS_AUTHKEY=tskey-auth-replace-me

# --- Runtime & Images ---
TZ=Europe/Bratislava
MONET_IMAGE_TAG=${image_tag}
# API_IMAGE=ghcr.io/awesomnest/monet-app-api
# WEB_IMAGE=ghcr.io/awesomnest/monet-app-web
COOKIE_SECURE=true
ALLOW_INSECURE_HTTP=false

# --- Database & Redis ---
POSTGRES_DB=monet
POSTGRES_ADMIN_PASSWORD=${postgres_admin_pw}
MIGRATOR_DB_PASSWORD=${migrator_pw}
APP_DB_PASSWORD=${app_pw}
REDIS_PASSWORD=${redis_pw}

# --- Auth ---
JWT_SECRET=${jwt}
# Bootstrap credentials for first login on an empty database (remove after creating your permanent admin on /bootstrap).
ADMIN_EMAIL=admin@example.invalid
ADMIN_PASSWORD=${admin_pw}

# --- Encrypted backups (required for schema upgrades; see deploy/backup-restore.md) ---
# Used when no mounted BACKUP_PASSPHRASE_FILE is present. Store an offline copy.
BACKUP_PASSPHRASE=${backup_passphrase}
# BACKUP_HOST_DIR=/srv/monet/backups
# BACKUP_SECRETS_DIR=/etc/monet/backup-secrets
# BACKUP_RCLONE_REMOTE=monet-drive:Monet Backups

# --- Optional: Slovakia eKasa receipt lookup ---
# EKASA_DAILY_CAP=200

# --- Optional: AI product suggestions (configure under Settings -> AI) ---
# OPENAI_API_KEY=
# AZURE_OPENAI_API_KEY=
# GEMINI_API_KEY=
# GROQ_API_KEY=
# LOCAL_AI_API_KEY=

# --- Optional: Shared product catalogue sync & leaflets ---
# CATALOGUE_SOURCE_URL=
# CATALOGUE_GITHUB_REPO=
# CATALOGUE_GITHUB_BRANCH=main
# CATALOGUE_GITHUB_PATH=catalogue.json
# CATALOGUE_GITHUB_TOKEN=
# LEAFLET_FEED_URL=

# --- Optional: Web Push VAPID keys (auto-generated in DB if omitted) ---
# VAPID_PUBLIC_KEY=
# VAPID_PRIVATE_KEY=
# VAPID_SUBJECT=mailto:admin@monet.local
EOF

  echo "Created OMV env file $target (permissions 600)."
  echo "Set MONET_DOMAIN and TS_AUTHKEY in $target before starting monet.yaml."
  echo "First admin credentials: ADMIN_EMAIL and ADMIN_PASSWORD in $target (remove them after /bootstrap setup)."
fi
