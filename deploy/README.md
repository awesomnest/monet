# Deploying MONET

MONET supports three production deployment targets using the same published container images (`ghcr.io/awesomnest/monet-app-api` and `ghcr.io/awesomnest/monet-app-web`) and public Docker Hub datastores (`postgres:16` and `redis:7`):

1. **[Docker Compose + Host Nginx (or reverse proxy)](#option-a-docker-compose--host-nginx)** — Uses [`compose.base.yaml`](compose.base.yaml) + [`compose.nginx.yaml`](compose.nginx.yaml).
2. **[TrueNAS Custom App](#option-b-truenas-custom-app)** — Renders a single paste-ready YAML manifest via [`render-compose.py`](render-compose.py).
3. **[Tailscale + Caddy (OpenMediaVault or any Docker host)](#option-c-tailscale--caddy-omv-or-docker)** — Uses [`monet.yaml`](../monet.yaml) with automatic Let's Encrypt HTTPS certificates over your private Tailnet and an env-driven `MONET_DOMAIN`.

Requires **Docker Compose v2.33.1 or later**. Each installation keeps its own storage, credentials, and encrypted backups.

---

## Container Image Tags

- **Stable releases:** `ghcr.io/awesomnest/monet-app-api:stable` and `ghcr.io/awesomnest/monet-app-web:stable` (or a pinned release tag such as `:0.3.0`).
- **Commit builds (`main`):** `:<commit-sha>` and the moving `:dev` channel.
- Always deploy matching API and Web tags together.
- Never share a database between `:dev` and `:stable` — Prisma migrations are forward-only.
- If pulling from a private GHCR package, sign in first (`docker login ghcr.io` with a token having `read:packages`). Public packages pull anonymously.

---

## Shared Configuration (Nginx & TrueNAS)

Create a local `.env.deploy` file describing the installation:

```dotenv
API_IMAGE_REF=ghcr.io/awesomnest/monet-app-api:stable
WEB_IMAGE_REF=ghcr.io/awesomnest/monet-app-web:stable
MONET_ENV_DIR=/etc/monet
WEB_ORIGIN=https://monet.example.com
```

On the deployment host, create these secret files inside `MONET_ENV_DIR` (restrict directory permissions to the account managing Compose, e.g. `chmod 700` / `600`). Use URL-safe random passwords (`openssl rand -hex 16`) or percent-encode special characters in URLs:

```dotenv
# postgres.env
POSTGRES_DB=monet
POSTGRES_ADMIN_PASSWORD=replace-postgres-admin-password
MIGRATOR_DB_PASSWORD=replace-migrator-password

# redis.env
REDIS_PASSWORD=replace-redis-password

# migrate.env
POSTGRES_ADMIN_URL=postgresql://postgres:replace-postgres-admin-password@postgres:15432/monet
MIGRATE_DATABASE_URL=postgresql://migrator:replace-migrator-password@postgres:15432/monet
APP_DB_PASSWORD=replace-app-password

# api.env
DATABASE_URL=postgresql://app:replace-app-password@postgres:15432/monet
REDIS_URL=redis://:replace-redis-password@redis:16379
JWT_SECRET=replace-with-at-least-32-random-characters
ADMIN_EMAIL=admin@example.invalid
ADMIN_PASSWORD=replace-with-a-12-char-bootstrap-password
```

- Set `WEB_ORIGIN` to the exact browser origin (including scheme and non-standard port if any). With an HTTPS browser origin, keep `COOKIE_SECURE=true` even when the internal hop from your reverse proxy to MONET is HTTP.
- Plain HTTP access (test data only) requires both `COOKIE_SECURE=false` and `ALLOW_INSECURE_HTTP=true` in `api.env`.
- Optional AI environment keys (`OPENAI_API_KEY`, `AZURE_OPENAI_API_KEY`, `GEMINI_API_KEY`, `GROQ_API_KEY`, `LOCAL_AI_API_KEY`) and `EKASA_DAILY_CAP` (default `200`) also live in `api.env`.
- Set `DALI_FOOD_SERVICE_ENABLED=true` in `api.env` to enable the opt-in DALI integration. For `compose.yaml` or `monet.yaml`, set it in the Compose `.env` instead. Recreate the API container to apply the setting, then sign in as an administrator and open **Settings → System → DALI**. Verify the setup over HTTPS before starting live sync. [Food service deployment and verification](../docs/architecture/dali-readonly-service-contract.md#deployment-and-verification)

---

## Option A: Docker Compose + Host Nginx

Start the stack from the repository root (publishes Web on `127.0.0.1:18480` and API on `127.0.0.1:18481`):

```bash
docker compose --env-file .env.deploy -f deploy/compose.base.yaml -f deploy/compose.nginx.yaml up -d
```

Install [`deploy/nginx-site.conf.example`](nginx-site.conf.example) with your domain name and TLS certificates, validate with `nginx -t`, and reload Nginx. If you change `WEB_PUBLISHED_PORT` or `API_PUBLISHED_PORT`, update the upstreams to match.

> **Existing Red Hat image volumes:** If an existing deployment was originally initialized with `registry.redhat.io/rhel9/postgresql-16` (`/var/lib/pgsql/data`), append `-f deploy/compose.redhat.yaml` to keep using those volumes without migrating, or migrate cleanly to official `postgres:16` using a verified backup ([backup and recovery guide](backup-restore.md)).

---

## Option B: TrueNAS Custom App

Create persistent `postgres` and `redis` datasets under a parent path such as `/mnt/tank/apps/monet` (with write permissions for the PostgreSQL and Redis container UIDs, and separate datasets for backups and config secrets).

Add these values to `.env.deploy` on the machine running the renderer:

```dotenv
MONET_ENV_DIR=/mnt/tank/apps/monet/config
TRUENAS_DATA_DIR=/mnt/tank/apps/monet
TRUENAS_BIND_IP=192.0.2.10
TRUENAS_PROXY_IP=192.0.2.20
WEB_PUBLISHED_PORT=18480
```

Render a self-contained manifest (references the host env files without embedding secret values):

```bash
python3 deploy/render-compose.py truenas .env.deploy /mnt/tank/apps/monet/config > monet.truenas.yaml
```

*(For an existing TrueNAS app initialized on Red Hat images, pass `--datastores redhat`.)*

1. In TrueNAS **Apps → Discover → Install via YAML**, name the app `monet` and paste `monet.truenas.yaml`.
2. Point your external reverse proxy (or Cloudflare Tunnel) at `http://<nas-ip>:18480`, preserving `Host` and overwriting `X-Forwarded-For` and `X-Forwarded-Proto`. Restrict the HTTP upstream port to that proxy at the network boundary.
3. The renderer automatically adds the TrueNAS **Web UI** shortcut (`x-portals`) from `WEB_ORIGIN`. See [`truenas-portal.yaml.example`](truenas-portal.yaml.example) for hand-edited YAML.
4. If the default ingress subnet (`172.29.81.0/24`) overlaps your network, set `MONET_INGRESS_SUBNET`, `MONET_INGRESS_IP_RANGE`, `MONET_INGRESS_GATEWAY`, and `MONET_WEB_IP` together.

### Upgrading a TrueNAS app

1. Ensure encrypted backups and the backup passphrase are configured before upgrading a populated database.
2. After the release images are published, pin both `API_IMAGE_REF` and `WEB_IMAGE_REF` in `.env.deploy` to the same release tag (for example, `:0.4.1`). The renderer uses these references for the TrueNAS image change. Keep the existing app name, dataset paths, env directory, and datastore image family.
3. Render and verify against your saved manifest:
   ```bash
   python3 deploy/render-compose.py truenas .env.deploy /mnt/tank/apps/monet/config \
     --upgrade-from monet.truenas.yaml > monet.truenas.next.yaml
   ```
4. Stop the app in **Apps → Installed**, select **Edit**, paste the new YAML, save, and start. Wait for the `migrate` job to succeed, then verify `/api/v1/ready` and sign in.

---

## Option C: Tailscale + Caddy (OMV or Docker)

[`monet.yaml`](../monet.yaml) runs PostgreSQL, Redis, migrations, API, Web, a Tailscale sidecar, and Caddy in a single Compose stack with **zero published host ports** and automatic Let's Encrypt HTTPS certificates over your private Tailnet.

### 1. Prepare Tailscale

In the [Tailscale Admin Console](https://login.tailscale.com/):
1. Enable **MagicDNS** (**Settings → MagicDNS**) and note your tailnet suffix (e.g. `tail1234.ts.net`).
2. Enable **HTTPS Certificates** on the same page.
3. Generate an **Auth Key** (**Settings → Keys**, Ephemeral or Reusable).

### 2. Configure the stack

Generate an OMV environment file with random secrets using [`scripts/init-env.sh`](../scripts/init-env.sh) (for example, `--tag dev` before publishing a release, or default `stable` after):

```bash
./scripts/init-env.sh --omv --domain monet.your-tailnet.ts.net --tag dev --output omv.env
```

Or paste [`monet.yaml`](../monet.yaml) into your OpenMediaVault Compose UI (or run `docker compose -f monet.yaml up -d`) with this `.env`:

```dotenv
# --- Domain & Tailscale ---
# Full hostname served by Caddy (automatically sets WEB_ORIGIN=https://<MONET_DOMAIN>).
MONET_DOMAIN=monet.your-tailnet.ts.net
# Optional Tailscale node name (defaults to monet; change for staging stacks).
TS_HOSTNAME=monet
TS_AUTHKEY=tskey-auth-replace-me

# --- Runtime & Images ---
# Controls both API runtime mode and default stack/volume prefix (monet_${NODE_ENV:-production}).
NODE_ENV=production
# Optional override for stack, container, and volume prefix (defaults to monet_${NODE_ENV:-production}).
# Set COMPOSE_PROJECT_NAME=monet to keep reusing legacy monet_* volumes.
# COMPOSE_PROJECT_NAME=monet
TZ=Europe/Bratislava
MONET_IMAGE_TAG=stable
COOKIE_SECURE=true
ALLOW_INSECURE_HTTP=false

# --- Database & Redis (generate distinct random passwords) ---
POSTGRES_DB=monet
POSTGRES_ADMIN_PASSWORD=replace-postgres-admin-password
MIGRATOR_DB_PASSWORD=replace-migrator-password
APP_DB_PASSWORD=replace-app-password
REDIS_PASSWORD=replace-redis-password

# --- Auth ---
JWT_SECRET=replace-with-at-least-32-random-characters
# Bootstrap credentials for first login on an empty database (remove after setup).
ADMIN_EMAIL=admin@example.invalid
ADMIN_PASSWORD=replace-with-a-12-char-bootstrap-password

# --- Encrypted backups (required for schema upgrades; see deploy/backup-restore.md) ---
# At least 16 characters (e.g. `openssl rand -hex 32`). Used when no mounted passphrase file is present.
BACKUP_PASSPHRASE=replace-with-at-least-16-random-characters
```

- **Running multiple instances on one host:** `monet.yaml` derives its project, volume, network, and container prefix from `${COMPOSE_PROJECT_NAME:-monet_${NODE_ENV:-production}}`. Setting `NODE_ENV=production` on one stack and `NODE_ENV=development` on a second stack automatically isolates their containers and volumes (`monet_production_*` vs `monet_development_*`) without requiring `COMPOSE_PROJECT_NAME`. Set `COMPOSE_PROJECT_NAME` (or pass `-p <name>`) for additional custom instances, or set `COMPOSE_PROJECT_NAME=monet` to keep reusing existing `monet_*` volumes. Give each instance its own `MONET_DOMAIN`, `TS_HOSTNAME`, `TS_AUTHKEY`, credentials, `BACKUP_PASSPHRASE`, and (if configured) `BACKUP_HOST_DIR` / `BACKUP_SECRETS_DIR` / `BACKUP_RCLONE_REMOTE`. Note that `NODE_ENV` is also passed to the `api` container (`development` enables Swagger/OpenAPI and relaxes the production `COOKIE_SECURE` check).
- **Standalone Caddy:** If you run Caddy outside `monet.yaml`, use [`deploy/Caddyfile`](Caddyfile) and export `MONET_DOMAIN` in Caddy's environment (Caddy reads `{$MONET_DOMAIN}` directly).
- **Backward compatibility:** If `MONET_DOMAIN` is unset and `TS_TAILNET` is set, `monet.yaml` automatically falls back to `${TS_HOSTNAME:-monet}.${TS_TAILNET}`.
- **Memory budget:** Running services in `monet.yaml` are capped at **1,344 MiB** combined (PostgreSQL `shared_buffers=128MB` / `max_connections=50`; Redis `maxmemory 96mb` with `noeviction` inside a 128 MiB cap; `migrate` uses 256 MiB while running). Measure real usage with (replace `monet_production` with your stack prefix if customized):
  ```bash
  docker stats --no-stream monet_production_postgres monet_production_redis monet_production_api monet_production_web monet_production_tailscale monet_production_caddy
  ```
- **Migrating an older OMV install from Red Hat images:** Existing volumes created by `registry.redhat.io/rhel9/postgresql-16` (`/var/lib/pgsql/data`) are not binary-compatible in place with official `postgres:16` (`/var/lib/postgresql/data`). Take a verified encrypted backup first ([backup and recovery guide](backup-restore.md)), start `monet.yaml` against fresh `pgdata`/`redisdata` volumes (keeping the old volumes intact as a fallback), and restore the backup via the packaged CLI.

---

## Receipt Photo Uploads

The API accepts JPEG, PNG, HEIC, and HEIF photos up to **15 MiB** each (and batch imports up to 100 photos). The included Nginx and Caddy configurations enforce a **16 MiB** body limit on general `/api/` requests, a **1501 MiB** limit on `/api/v1/receipts/batch`, and disable request buffering. Mirror these limits on any additional reverse proxy in front of MONET.

---

## First-Time Verification & Recovery

1. Open `/login` and `/api/v1/ready` through your browser-facing HTTPS URL.
2. On a fresh database, sign in with `ADMIN_EMAIL` and `ADMIN_PASSWORD`, create your permanent administrator on `/bootstrap`, remove both bootstrap credentials from the API environment, and redeploy `api`.
3. Sign in with your permanent account and reload the page to verify refresh-cookie sessions work end-to-end.
4. Set up encrypted local (and optional Google Drive) backups before upgrading a populated database — the migration job requires a verified pre-upgrade checkpoint before applying pending schema changes. See **[deploy/backup-restore.md](backup-restore.md)**.
