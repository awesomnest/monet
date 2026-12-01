# Contributing to MONET

Thank you for your interest in contributing to MONET!

## Development Setup

### Prerequisites
- **Node.js 22** (`.nvmrc` specifies the exact version) and **npm 11**
- **Docker** with Compose v2.33.1+ (for PostgreSQL 16 and Redis 7)
- **Bash** and **OpenSSL** (for `./scripts/init-env.sh`)

### Run Locally
```bash
# 1. Create a private local .env with random secrets
./scripts/init-env.sh

# 2. Start PostgreSQL and Redis on 127.0.0.1
docker compose -f compose.yaml -f deploy/compose.dev.yaml up -d --wait postgres redis

# 3. Apply database migrations
docker compose -f compose.yaml -f deploy/compose.dev.yaml run --rm --build migrate

# 4. Install dependencies
npm ci

# 5. Start the API and web dev servers (in two terminals)
set -a && . ./.env && set +a
npm run dev:api   # API on http://127.0.0.1:18481
npm run dev:web   # Web UI on http://127.0.0.1:18480
```

## Verification Checks

Run the full check suite locally before opening a pull request:

```bash
npm run lint
npm test               # API + Web unit tests
npm run test:e2e       # API integration tests (uses a throwaway PostgreSQL schema)
npm run build
```

## Guidelines

- **Branch naming:** Create a topic branch (`feature/<name>`, `fix/<name>`, `docs/<name>`). Never push directly to `main`.
- **Money is never a float:** Always use fixed-precision decimals (`NUMERIC` in PostgreSQL, Prisma `Decimal`, `decimal.js`).
- **Offline-first & AI-optional:** Core finance, receipts, reporting, and budgeting must work with AI disabled and without internet access.
- **Auditability:** Financial and administrative write endpoints must record an audit entry in the same database transaction (verified by `apps/api/test/quality-gates.e2e-spec.ts`).
- **Environment variables:** Validate new variables in `apps/api/src/config/env.ts` and document them in `.env.example` and the relevant Compose files. Never print secrets in logs or error messages.
- **Changelog:** Prepend a concise entry under `## [Unreleased]` in [CHANGELOG.md](CHANGELOG.md) following [Keep a Changelog 1.1.0](https://keepachangelog.com/en/1.1.0/). CI runs `scripts/check-changelog.mjs` on PRs to `main`.
- **Architecture diagrams:** If you edit `docs/architecture/solution.drawio`, re-export all PNG previews as described in [docs/architecture/README.md](docs/architecture/README.md#export-diagram-previews).
- **Privacy:** Never commit `.env`, `samples/`, `backups/`, personal receipts, bank CSVs, or real financial data.

## Pull Requests

Keep PRs focused and small. Summarize the change, explain any schema or deployment impact, and list the checks you ran.
