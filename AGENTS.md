# MONET: instructions for AI coding assistants

Self-hosted household finance and price intelligence platform. See [README.md](README.md) and [docs/architecture/README.md](docs/architecture/README.md) for product overview, setup, and architecture.

## Layout

- `apps/api`: NestJS API (TypeScript, ESM, Prisma, PostgreSQL, Redis, BullMQ)
- `apps/web`: Vue 3 PWA, served by nginx in production
- `compose.yaml`: local Docker Compose stack
- `deploy/`: production Compose base & overlays (Nginx, TrueNAS, optional Red Hat override), Caddyfile, backup/restore guide, renderer
- `monet.yaml`: Tailscale + Caddy production Compose stack (OMV or any Docker host)
- `scripts/init-env.sh`: creates a local `.env` with random secrets

## Commands

```bash
npm ci
npm run lint
npm test               # unit tests
npm run test:e2e       # integration tests (needs PostgreSQL and Redis running; uses a throwaway schema)
npm run build
```

To start local PostgreSQL and Redis for `npm run test:e2e` (if not already running):

```bash
test -f .env || ./scripts/init-env.sh
docker compose -f compose.yaml -f deploy/compose.dev.yaml up -d --wait postgres redis
```

Node 22, npm 11. See [CONTRIBUTING.md](CONTRIBUTING.md) and [README.md](README.md) for the full development setup.

## Rules

- Never commit `.env`, `samples/`, `backups/`, receipts, photos, or secrets. Never print secret values in logs or chat.
- Money is never a float. Always use fixed-precision decimals (`NUMERIC` in PostgreSQL, `Decimal` in Prisma / `decimal.js`).
- Environment variables are validated in `apps/api/src/config/env.ts`. Add new ones there and document them in `.env.example`, `monet.yaml`, and `deploy/compose.base.yaml` as applicable.
- In Compose files, write `$$` for a literal `$`. `${...}` is always interpolated by Compose.
- Services bind to `127.0.0.1` or the internal container address, never `0.0.0.0` outside container mode.
- Always run `npm run lint`, `npm test`, `npm run test:e2e`, and `npm run build` before every push (start local PostgreSQL and Redis via `compose.dev.yaml` if needed so `test:e2e` runs locally, not only in CI).
- Whenever `docs/architecture/solution.drawio` changes, re-export every page to PNG and include the previews in the same pull request. [Diagram export instructions](docs/architecture/README.md#export-diagram-previews)
- Every pull request into `main` must add an entry to [CHANGELOG.md](CHANGELOG.md). Follow [Keep a Changelog 1.1.0](https://keepachangelog.com/en/1.1.0/) and prepend the entry in the appropriate category under `Unreleased`.
- Keep the build version in `Unreleased` in sync with the application package versions. For a release, put a dated `## [version] - YYYY-MM-DD` section directly below `Unreleased`, move the included entries into it, and update the package versions, lockfile, and comparison links.
- Keep changes small and focused. Do not refactor code unrelated to the task.

## Contribution workflow

- Analyze the issue against the existing architecture, code, and tests. Ask for clarification before implementing ambiguous requirements.
- Create a new branch for each task (`feature/<short-name>`, `fix/<short-name>`, `docs/<short-name>`). Never push directly to `main`.
- Update relevant documentation in the same branch.
- Open a pull request once implementation, verification, and documentation are complete, summarizing the change and the checks run.
