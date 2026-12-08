# MONET

**Self-hosted household finance, receipt scanning, and price intelligence platform.**

MONET combines everyday household accounting with line-item receipt tracking so you can build a long-term product and price history — **without cloud lock-in, without mandatory internet access, and without mandatory AI**.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/dashboard-desktop-dark.webp">
    <source media="(prefers-color-scheme: light)" srcset="docs/screenshots/dashboard-desktop-light.webp">
    <img alt="MONET Dashboard" src="docs/screenshots/dashboard-desktop-light.webp" width="900">
  </picture>
</p>

> **Regional note:** Automatic QR receipt lookup uses Slovakia's public **eKasa** verification service (*Finančná správa SR*). Every other capability — manual transactions, bank statement CSV imports, multi-currency accounts with ECB rates, multi-cadence budgets, investments, loans, net worth, inflation & price analytics, and encrypted backups — works anywhere.

---

## Highlights

- **Household Ledger & Accounts** — Checking, cash, savings, credit card, investment, and loan accounts with derived balances, exact fixed-precision decimal math (`NUMERIC` / `Decimal`, never floats), multi-currency bookings with cached ECB exchange rates, debit/credit cards, joint account access control, and dated balance reconciliation.
- **Bank Statement CSV Import** — Memory-only two-step **Preview → Confirm** import with built-in SLSP (George) and Revolut presets plus a generic column mapper, automatic ±3-day matching against existing receipts/transactions, and optional closing-balance reconciliation. [CSV import guide](docs/bank-csv-import.md)
- **Receipt Capture, Discounts & PWA Offline Mode** — Live camera QR scanner (with flashlight toggle & wake lock), native camera photo decode, Android/desktop Web Share Target, batch historical import, code-only IndexedDB offline outbox, and receipt-item discount attribution (Clubcard / end-of-receipt discounts) for exact net unit prices. Uploaded photos are decoded in memory and discarded — never stored on disk. [Receipt workflows](docs/receipt-workflows.md) · [Item workflows](docs/receipt-item-workflows.md)
- **Product Catalogue, Shopping Lists & Leaflets** — Products, brands, variants/sizes, 3-level bilingual (EN/SK) categories, shop-specific & global item mappings, unit-normalized price history, shared catalogue sync, smart shopping lists with a cheapest single-shop / 2-shop optimizer, and promotional supermarket leaflets ("letáky") with deal matching.
- **Multi-Cadence Budgets & Recurring Events** — Daily, weekly, monthly, and yearly recurring or one-time budgets, overall household limits, parent-category spend rollups, pace indicators, 3-month averages, plus recurring seasonal events (including Gregorian Easter rules) and pre-event planning.
- **Investments, Loans & Net Worth** — Track investment contributions and offline market valuations, loan terms and atomic principal/interest split repayments, and historical EUR Net Worth trends.
- **Analytics, Inflation & Predictions** — Personal Inflation Index (expenditure-weighted Laspeyres basket), per-product/category Price Alerts, deterministic offline Spending Predictions, cross-shop basket comparisons, savings rate & runway, and volume-vs-price decomposition.
- **Privacy-First Notifications & At-the-Shop Sessions** — Opt-in Web Push (auto-generated encrypted VAPID keys, strict browser push-endpoint allowlist, lock-screen-safe Privacy mode, quiet hours), in-app feed, and zero-permission "At the shop" sessions without geolocation tracking.
- **Optional AI Suggestions** — Disabled by default. Supports OpenAI, Azure OpenAI, Gemini, Groq, and local OpenAI-compatible HTTPS endpoints with encrypted key storage, up to 10-model automatic fallback, configurable batch sizes, and periodic/manual Inbox re-checks.
- **Security & Operations** — Argon2id passwords, rotating `HttpOnly` / `SameSite=Strict` refresh tokens with family reuse revocation, server-side RBAC (`ADMIN`, `ADULT`, `CHILD`), append-only PostgreSQL audit logs, restricted runtime DB role, non-root containers, and AES-256-GCM encrypted daily/manual backups with optional rclone cloud sync. [Security policy](SECURITY.md)

---

## Quick Start (Docker Compose)

Requires **Docker** with **Compose v2.33.1+**, **Bash**, and **OpenSSL**.

```bash
./scripts/init-env.sh
docker compose up --build --wait
```

This builds the API and web UI locally, starts PostgreSQL 16 and Redis 7, provisions database roles, applies Prisma migrations, and publishes the app on `127.0.0.1:18480`.

1. Open `http://127.0.0.1:18480` (for local evaluation with test data; use HTTPS for real financial data).
2. Sign in with `ADMIN_EMAIL` and `ADMIN_PASSWORD` from `.env` and create your permanent administrator account on `/bootstrap`.
3. Remove `ADMIN_EMAIL` and `ADMIN_PASSWORD` from `.env`, then run `docker compose up -d api` to reload.
4. Check PostgreSQL, Redis, and background worker readiness at `http://127.0.0.1:18480/api/v1/ready`.

`docker compose down` stops the stack while keeping its data volumes. For encrypted backups and recovery, see [deploy/backup-restore.md](deploy/backup-restore.md).

---

## Production Deployment

See the consolidated deployment guide in **[deploy/README.md](deploy/README.md)** covering:

- **Docker Compose + Host Nginx** (or any HTTPS reverse proxy)
- **TrueNAS Custom App** (via `deploy/render-compose.py`)
- **Tailscale + Caddy** (`monet.yaml` for OpenMediaVault or any Docker host, with env-driven `MONET_DOMAIN` and `TS_HOSTNAME`)
- **Backups, Upgrades & Recovery** ([deploy/backup-restore.md](deploy/backup-restore.md))

---

## Local Configuration Reference

`./scripts/init-env.sh` creates a private `.env` (mode `0600`) with random hex secrets from [`.env.example`](.env.example).

| Variables | Purpose |
| --- | --- |
| `WEB_PORT`, `TZ`, `POSTGRES_DB` | Local web port, application time zone, and database name (set before initializing the DB volume). |
| `POSTGRES_ADMIN_PASSWORD`, `MIGRATOR_DB_PASSWORD`, `APP_DB_PASSWORD` | Separate passwords for PostgreSQL superuser init, schema migrations (`migrator`), and restricted runtime queries (`app`). |
| `REDIS_PASSWORD`, `JWT_SECRET` | Redis authentication and JWT signing secret (at least 32 characters). |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | One-time bootstrap login on an empty database (password ≥ 12 chars; remove after creating your permanent admin). |
| `DEV_POSTGRES_PORT`, `DEV_REDIS_PORT`, `DATABASE_URL`, `MIGRATE_DATABASE_URL`, `REDIS_URL` | Host loopback (`127.0.0.1`) connections for hot reload and integration tests. |
| `NODE_ENV`, `API_PORT`, `COOKIE_SECURE`, `ALLOW_INSECURE_HTTP` | Runtime mode and cookie transport security flags. |
| `MONET_IMAGE_TAG`, `API_IMAGE`, `WEB_IMAGE`, `MONET_DOMAIN`, `WEB_ORIGIN`, `TS_HOSTNAME`, `TS_AUTHKEY`, `TS_TAILNET` | Optional Tailscale + Caddy image tags, hostname/origin, and auth settings (`monet.yaml`, `deploy/Caddyfile`). |
| `EKASA_*` | Optional Slovakia eKasa lookup endpoint, headers, throttle interval, and daily cap (default `200`). |
| `BACKUP_HOST_DIR`, `BACKUP_SECRETS_DIR`, `BACKUP_RCLONE_REMOTE` | Backup storage, mounted passphrase secrets directory, and optional rclone cloud destination. |
| `CATALOGUE_SOURCE_URL`, `CATALOGUE_GITHUB_*` | Optional shared product catalogue pull and PR settings. |
| `DALI_FOOD_SERVICE_ENABLED` | Enables the default-off DALI food service and its administrator settings. |

---

## Using Key Features

### Product Catalogue & Shared Sync

Administrators and adults manage products, brands, variants, and item mappings under **Settings → Catalogue** (categories live under **Settings → Household → Categories**):

- Search products by name or brand, set default units/categories, manage size variants & barcodes, and inspect unit-normalized **Price history** across shops.
- Merge duplicate products transactionally (moves receipt items and mappings to the target and writes an audit record).
- Open **Settings → Catalogue → Catalogue sync** to preview a pull, import/export JSON (up to 2 MiB), resolve conflicts, or open a catalogue PR. Local manual mappings take precedence at the same key. Configure `CATALOGUE_SOURCE_URL` (HTTPS JSON) and optionally `CATALOGUE_GITHUB_REPO`, `CATALOGUE_GITHUB_BRANCH`, `CATALOGUE_GITHUB_PATH`, and `CATALOGUE_GITHUB_TOKEN`.

### Read-only DALI Integration

After enabling `DALI_FOOD_SERVICE_ENABLED` in the API deployment, an administrator can use **Settings → System → DALI** to approve individual food categories and issue, rotate, or revoke DALI credentials. Access covers approved food catalogue, purchases, prices, and offers through the `food.read` scope. Approval applies to each selected category individually.

MONET displays a token once when it is issued or rotated. Copy it into DALI’s secret store and update DALI immediately after rotation, because the previous token stops working. Use HTTPS and verify the integration with test data before enabling live sync. [DALI setup and service contract](docs/architecture/dali-readonly-service-contract.md#deployment-and-verification)

### Optional AI Product Suggestions

MONET starts with AI set to **Off**. Under **Settings → AI**, an administrator can choose a provider and save connection details:

| Provider | Model(s) and endpoint | API key |
| --- | --- | --- |
| OpenAI | Chat Completions model name(s), comma-separated for fallback | Required |
| Azure OpenAI | Deployment name(s) and HTTPS resource URL (e.g. `https://your-resource.openai.azure.com`) | Required |
| Gemini | Model name(s), comma-separated for fallback (e.g. `gemini-2.5-flash, gemini-2.5-flash-lite`) | Required |
| Groq | Model name(s), comma-separated for fallback (e.g. `llama-3.3-70b-versatile, llama-3.1-8b-instant`) | Required |
| Local | Model name(s) and HTTPS OpenAI-compatible base URL (e.g. `https://your-server.example/v1`) | Optional |

- UI-saved keys are encrypted at rest with AES-256-GCM (derived from `JWT_SECRET`). Environment fallbacks (`OPENAI_API_KEY`, `AZURE_OPENAI_API_KEY`, `GEMINI_API_KEY`, `GROQ_API_KEY`, `LOCAL_AI_API_KEY`) are used when no key is saved in the UI. Re-enter UI-saved keys after rotating `JWT_SECRET`.
- List up to 10 comma-separated models in priority order for automatic fallback; **Test connection** checks every listed model.
- Configure **Items per AI call** (`1`–`100`, default `100`; chunked internally into focused LLM requests of up to `18` unique items), **Periodic Inbox re-check** (`5`–`1440` minutes, default `60`, or `0` to disable), **Reasoning mode** (`Balanced` default for light reasoning vs. `Fast`), and **Catalogue language** (`Slovak` default, `English`, or `Auto-detect`). Review suggestions in the dedicated **Product mapping** workspace (`/mapping`) across **AI Ready**, **Needs Manual Match**, and **Recently Mapped & Rules** tabs with **By product** / **By receipt** grouping, mobile **Focus cards** review, 1-click **Approve**, **Check Inbox with AI**, and **Refresh open AI suggestions**; live WebSocket updates (`/api/v1/inbox/ai-check/ws`) stream queued, processing, suggested, unmatched, retrying, rejected, and failed counts plus item outcomes in real time while `/inbox` stays focused on receipt/accounting alerts. On mobile, tapping `+` launches the QR scanner immediately (holding `+` opens transaction/receipt quick add), followed by a 2-step Account/Card/Beneficiary confirmation sheet with saved quick presets.
- Only receipt item names, merchant names, quantity/size indicators (no prices, totals, or account details), existing household categories and products (with existing variants), and up to 12 confirmed household mapping examples are sent. Common household and grocery subcategories (up to 3 levels) are pre-seeded, approving a suggestion for an unmapped category automatically creates and links the bilingual (`nameSk` / `nameEn`) category plus any missing parent levels within the 3-level limit, **Review** lets you edit/add product variants inline, and **Settings → Categories** supports merging categories cleanly. Rejected suggestions stay suppressed and leave the line open for manual mapping.

### Users, Roles & Households

- **ADMIN** — Full access, user/person management, system settings, AI, backups/restore, audit log.
- **ADULT** — Transactions, accounts (respecting per-account access levels), receipts, Inbox, catalogue, budgets, reports.
- **CHILD** — Upload receipts and select a beneficiary only; no access to balances, transactions, or reports.

---

## Local Development

Requires **Node.js 22** (`.nvmrc`) and **npm 11**. Stop the full local Compose stack first if running on the same ports.

```bash
./scripts/init-env.sh   # once, if .env does not exist yet
docker compose -f compose.yaml -f deploy/compose.dev.yaml up -d --wait postgres redis
docker compose -f compose.yaml -f deploy/compose.dev.yaml run --rm --build migrate
npm ci
set -a && . ./.env && set +a
npm run dev:api         # API on http://127.0.0.1:18481
```

In a second terminal:

```bash
npm run dev:web         # Web UI on http://127.0.0.1:18480 (proxies /api to API)
```

With `NODE_ENV=development`, the generated OpenAPI specification is available at `http://127.0.0.1:18481/api/v1/openapi.json`.

### Verification Checks

```bash
npm run lint
npm test               # API + Web unit tests
npm run test:e2e       # API integration tests (uses a throwaway PostgreSQL schema)
npm run build
```

CI also runs the API integration suite inside a Docker network with **no internet route** (`scripts/test-offline.sh`), verifies end-to-end encrypted backup & restore (`scripts/test-backup-restore.sh`), enforces `npm audit` and Trivy container vulnerability gates, and runs CodeQL.

---

## Tech Stack & Architecture

- **Backend:** NestJS 12 (TypeScript, ESM), Prisma 7, PostgreSQL 16, Redis 7, BullMQ
- **Frontend:** Vue 3, Vite 8, Pinia, Vue Router, vue-i18n (EN/SK), ECharts, TanStack Table, Reka UI, `zxing-wasm` PWA
- **Architecture docs & diagrams:** [docs/architecture/README.md](docs/architecture/README.md) · [Roadmap](ROADMAP.md) · [Changelog](CHANGELOG.md)

---

## Security, Contributing & License

- **Security:** See [SECURITY.md](SECURITY.md) for private vulnerability reporting and trust boundaries.
- **Contributing:** See [CONTRIBUTING.md](CONTRIBUTING.md) for development conventions and pull-request guidelines.
- **License:** Licensed under the [GNU Affero General Public License v3.0](LICENSE) (`AGPL-3.0-only`).
