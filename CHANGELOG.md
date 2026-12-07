# Changelog

This file records changes to MONET. Its format follows [Keep a Changelog 1.1.0](https://keepachangelog.com/en/1.1.0/) and versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

Builds from `main` use version `0.4.1` with the full commit SHA as build metadata.

### Added

- Scheduled Recurring Transactions & Bill Reminders (#23): added `recurring_rules` and idempotent `recurring_occurrences` (`20261205010000_recurring_transactions`), `RECURRING_DUE` Inbox items, `BILL_DUE` notifications (`bill_reminders` preference), audited `/recurring-rules` CRUD + `run-now` / `approve` / `skip` endpoints supporting `APPROVE_IN_INBOX`, `AUTO_BOOK`, and loan split payments, daily BullMQ `process-recurring-rules` scheduling (`0 6 * * *` `Europe/Bratislava`), exact `SCHEDULED` obligations in Spending Predictions, and **Settings → Recurring transactions** (`RecurringRulesPanel.vue`, EN/SK).
- Bank CSV & Transaction Auto-Categorization Rules (#22): added `transaction_rules` (`20261205000000_transaction_rules`) with deterministic offline matching (`COUNTERPARTY`, `DESCRIPTION`, `IBAN` via `CONTAINS`, `EXACT`, or safe ReDoS-guarded `REGEX`), audited CRUD + `/transaction-rules/test` endpoints, automatic rule suggestions during bank CSV preview (plus IBAN column detection), one-click **Remember rule** persistence during CSV commit, and **Settings → Auto-categorization rules** (`TransactionRulesPanel.vue`, EN/SK).
- Publish the public product roadmap in `ROADMAP.md` (linked from `README.md`) covering the `v0.5.0` and `v0.6.0` milestones (#22–#27): Bank CSV & Transaction Auto-Categorization Rules, Scheduled Recurring Transactions & Bill Reminders, Savings Goals / Sinking Funds, Unified Household Search (`Cmd+K`) & Warranty Vault, Annual Financial Export Pack & Printable Reports, and Child Pocket Money & Financial Literacy Mode.
- Support `BACKUP_PASSPHRASE` as an optional environment-variable fallback (minimum 16 characters, validated in `env.ts` without logging secret values) when no mounted `BACKUP_PASSPHRASE_FILE` is present across `monet-deploy-migrate.mjs`, `BackupsService`, and `restore-cli.ts`; pass `BACKUP_PASSPHRASE` in `monet.yaml` and `compose.yaml`, auto-generate it in `scripts/init-env.sh --omv`, and document file-over-env precedence in `.env.example`, `deploy/README.md`, and `deploy/backup-restore.md`.

### Changed

- Improved AI product classification, Inbox review, and category management (`ai-provider.ts`, `ai-suggestions.service.ts`, `categories.service.ts`, `category-names.ts`, `product-variants.service.ts`, `receipt-classification.service.ts`, `InboxView.vue`, `ReceiptClassificationPanel.vue`, `CategoriesPanel.vue`): pre-seeded a planned 3-level bilingual starter category hierarchy (`20261204000000_starter_category_hierarchy`); instructed AI providers to pick short canonical general `productName` values with varieties/sizes in `variant`, choose specific leaf subcategories, avoid classifying packaged goods as fresh produce (`HELLO JAHODA 100 g`), treat `merchantName` only as a weak tie-breaker for ambiguous abbreviations (respecting mixed-assortment stores like `dm`), enable JSON object mode on batch calls with 400/422 fallback, and unwrap `<think>`/markdown/wrapped batch arrays; ranked prompt products by batch token overlap, usage count, and recency; matched variants case- and diacritics-insensitively (`normalizeComparable`); created missing intermediate parent levels within 3 levels; added **Refresh open AI suggestions** (`POST /inbox/ai-check` `{ includeOpenSuggestions: true }`), inline variant creation/prefill in manual Review (`newVariant`), and audited category merge (`GET /categories/:id/merge-preview`, `POST /categories/:id/merge`); and updated `README.md`, `en.ts`, and `sk.ts`.

## [0.4.1] - 2026-12-03

### Added

- Add authenticated realtime WebSocket progress notifications (`/api/v1/inbox/ai-check/ws` and `GET /api/v1/inbox/ai-check/status`) for Inbox AI checks (`AiCheckRealtimeService`, `AiCheckSocketService`, `useAiCheckSocket`, and `AiCheckStatusPanel`), streaming live queued, processing, suggested, unmatched, retrying/rate-limited, rejected, and failed counts plus per-item outcomes into `InboxView` and `AiSettings`, automatically refreshing Inbox items silently in place and updating Vite dev proxy (`ws: true`) and `deploy/nginx-site.conf.example` WebSocket headers.
- Add administrator DALI settings in English and Slovak for food category approval and service credential issuance, rotation, and revocation.
- Add a default-off DALI food service API with scoped service credentials, food-only price observations, and resumable catalogue, purchase, and offer feeds.
- Optional Groq AI provider (`GROQ` / `GROQ_API_KEY`, OpenAI-compatible `https://api.groq.com/openai/v1/chat/completions`) in Settings → AI, API configuration/Compose templates, and documentation, with `reasoning_effort` tuning for Groq reasoning models (`qwen3` / `gpt-oss`).
- Auto-create and link bilingual AI-suggested categories (`categoryNameSk` / `categoryNameEn` + optional `parentCategoryName` within the 3-level limit) via `CategoriesService.findOrCreateFromAi` when approving suggestions in Inbox, bulk **Accept by confidence**, or receipt item classification; pass existing household categories in AI prompts so AI reuses existing categories first; and display suggested variants and new-category creation status in `ReceiptClassificationPanel.vue`.

### Changed

- Document the scoped read-only food service contract for DALI.
- Enabled side-by-side multi-instance deployments in `monet.yaml` by deriving the Compose project name, volume/network prefixes, and all service `container_name` values from `${COMPOSE_PROJECT_NAME:-monet_${NODE_ENV:-production}}` and passing `NODE_ENV` through to the `api` container (`${NODE_ENV:-production}`); existing single-instance installs can set `COMPOSE_PROJECT_NAME=monet` to keep reusing `monet_*` volumes.
- Added `--omv` mode (`--tag`, `--domain`, `--hostname`, `--output`) to `scripts/init-env.sh` to generate `monet.yaml` production `.env` files with `COOKIE_SECURE=true` and no local `127.0.0.1` connection URLs, and documented `MONET_IMAGE_TAG`, `API_IMAGE`, `WEB_IMAGE`, `WEB_ORIGIN`, and the `monet.yaml` `COOKIE_SECURE` requirement in `.env.example`, `README.md`, and `deploy/README.md`.
- Switched published GHCR container package names from `ghcr.io/awesomnest/monet-api` and `ghcr.io/awesomnest/monet-web` to `ghcr.io/awesomnest/monet-app-api` and `ghcr.io/awesomnest/monet-app-web` across CI, release image tagging, `monet.yaml`, and `deploy/README.md` so the public repository uses dedicated packages without sharing legacy private builds.
- Reduced AI API calls and token costs across `ai-provider.ts`, `ai-suggestions.service.ts`, `queue.service.ts`, and `inbox.service.ts`: set `reasoning_effort` (`none` for `gemini-2.5-flash*`, `low` for `gemini-2.5-pro`/`gemini-3*`), compacted batch requests by grouping items per merchant, normalized `rawName`/`merchantName` deduplication, reused existing open `AI_SUGGESTION`s and unique local `Product.name` matches with zero AI calls, added a 60s per-model `429` cooldown with immediate deferred `aiRetryAfter` backoff instead of rapid BullMQ retry loops, preserved product matches on variant-size collisions, and skipped sibling `AI_SUGGESTION`s already resolved in `minimumConfidence` bulk approvals.
- Updated `README.md` and AI settings help text (`en.ts`, `sk.ts`) to note that existing household category names are sent alongside receipt item and merchant names.

### Fixed

- Fixed receipt QR scans and photo uploads getting stuck in the offline outbox until a page refresh by ensuring `useOutboxStore.flush()` always clears `activeFlush` on early returns (such as an empty outbox at startup or failed offline reconnect), preventing concurrent `outbox.load()` calls from resetting actively syncing items, and keeping `useReceiptUpload` `photoChain` moving if queuing a photo fails unexpectedly.
- Coerced common AI product unit aliases (`g`/`gr`/`ml`/`dl`/`cl`/`ks`/`pcs`) and numeric `sizeAmount` values into normalized `KG`/`L`/`PIECE` decimals in `classificationSchema` (`apps/api/src/ai/product-suggestion.ts`), clarified conversion rules in AI prompts (`apps/api/src/ai/ai-provider.ts`), accepted `null` `finish_reason` on complete responses, and preserved product suggestions when only `variant` cannot be parsed instead of dropping the whole item.

## [0.4.0] - 2026-12-01

### Added

- Open-source repository scaffolding: GNU AGPL-3.0-only `LICENSE`, `SECURITY.md`, `CONTRIBUTING.md`, `.github/CODEOWNERS`, GitHub Issue and Pull Request templates, a pinned GitHub CodeQL workflow (`.github/workflows/codeql.yml`), and an optional `deploy/compose.redhat.yaml` override for existing Red Hat PostgreSQL/Redis volumes.
- Privacy-first notifications and zero-permission "At the shop" shopping sessions (PR 2 of 2): added `push_subscriptions`, `notification_preferences`, `notification_items`, and `shopping_sessions` (`20261129120000_notifications_and_shopping_sessions`); added Web Push delivery via `web-push` with auto-generated AES-256-GCM-encrypted VAPID keys stored in `settings` (`web_push.vapid`, with optional `VAPID_PUBLIC_KEY`/`VAPID_PRIVATE_KEY`/`VAPID_SUBJECT` env overrides), an HTTPS browser push-service SSRF endpoint allowlist (`push-endpoint.ts`), automatic `404`/`410` subscription pruning, per-user opt-in preferences with lock-screen-safe **Privacy mode** (default on) and `Europe/Bratislava` quiet hours, and in-app feed + unread badge + browser Notification fallback; wired non-blocking post-commit triggers for 80%/100% `Decimal` budget thresholds (respecting `AccountAccessService` and per-cadence period start dates), receipt price warnings (`PRICE_ALERT`), supermarket leaflet bargains (`LEAFLET_DEAL`), admin-only backup/cloud upload failures (`BACKUP_FAILURE`), receipt attention (`FAILED_IMPORT`, `UNREADABLE_QR`, `TOTAL_MISMATCH`, and `CHILD` uploads), daily cleanup in `QueueService`, and zero-permission **I'm at the shop** shopping sessions (`POST/DELETE /shopping-lists/:id/shop-session`, 90 min default with extend/end and automatic end when booking a linked receipt, keeping `Permissions-Policy: geolocation=()` untouched); and added `sw.js` `push`/`notificationclick` handlers, `NotificationBell.vue`, `NotificationsPanel.vue` (`/settings/notifications` and standalone `/notifications` for `CHILD`), and the At-the-shop bar in `ShoppingListsView.vue`.
- PWA experience polish (PR 1 of 2): refreshed MONET brand icons (`icon.svg`, `icon-192.png`, `icon-512.png`, `icon-maskable-512.png`, `apple-touch-icon.png`, `badge-96.png`, `favicon.ico`, plus deterministic `apps/web/scripts/generate-icons.mjs`) matching the industrial-orange and dark-slate design language; added an instant, theme-aware pre-mount launch splash screen (`index.html` + `bootSplash.ts`) dismissed once Vue and initial auth/route readiness complete; upgraded `sw.js` and `usePwa.ts` to a controlled `SKIP_WAITING` update lifecycle with automatic update checks on app resume/reconnect/hourly and a manual **Check for updates** action + app version/build display in `UserMenu.vue` (with update banners shown even when signed out); added in-app install support (`beforeinstallprompt` + collapsible iOS Safari *Add to Home Screen* guide), App Badging API synchronization with the open Inbox count, Android/desktop Web Share Target (`POST /share-target` local handoff into `/upload?shared=1` online and offline), Screen Wake Lock during live QR scanning (`QrScanner.vue`), `Cache-Control: no-cache` on `/manifest.webmanifest`, and standalone overscroll containment.
- Add-to-shopping-list prompt when assigning a missed receipt item to a recurring or event shopping list: `PUT /receipt-items/:id` now detects when a newly assigned receipt item is not yet on the event's shopping list (or when a recurring event has no shopping list yet) and returns `shoppingListSuggestion`; `POST /shopping-lists/:id/items` supports `status: 'PURCHASED'` with `purchasedReceiptItemId` (for `ADMIN`/`ADULT` with read access to the receipt) so added items stay checked off on the current occurrence and automatically clone as `PENDING` into future recurring occurrences; and `ReceiptDetailView.vue` shows a confirmation popup to add the item or create the event's first shopping list.
- Massive PR test coverage & automated PR quality gates: configured Vitest `v8` coverage instrumentation and enforced ratchet thresholds (`npm run test:coverage`) across core API business-logic modules and Web router/store/API/utility modules; added API unit specs (`account-access.spec.ts`, `users.service.spec.ts`) and integration suites (`events-and-tags.e2e-spec.ts`, `users-and-auth-security.e2e-spec.ts`); expanded the Vue Web test suite from 25 to 40 test files (adding router/auth guard tests, all MVP3/MVP4 reporting panels, shopping optimizer, dialogs, and core views); added a Playwright real-browser smoke suite (`apps/web/e2e/smoke-core.spec.ts`, Desktop + Mobile Chromium) wired into `local-compose` CI; added a zero-drift Prisma schema vs. SQL migrations check (`scripts/check-prisma-drift.mjs`, `npm run check:prisma-drift`) with exact FK/index alignment in `schema.prisma`; and expanded CI OpenAPI contract checks to verify all v0.4.0 endpoints.
- Supermarket Leaflets ("Letáky") engine: added `promotional_offers` (`20261127160000_promotional_offers`) with `MANUAL`, `AI_LEAFLET`, and `FEED_SYNC` sources, loyalty card badges (`Clubcard`, `Lidl Plus`, etc.), automatic unit normalization & product matching, and product-merge FK migration; added audited `/leaflets/offers`, `/leaflets/offers/batch`, `/leaflets/extract-preview` (opt-in Vision AI flyer screenshot preview reusing Settings AI providers), and admin `/leaflets/sync` with pluggable `LeafletSourceAdapter` and optional `LEAFLET_FEED_URL`; integrated active leaflet offers directly into the Cheapest-Shop Optimizer, shopping-list deal matching, and `MIN_PRICE` bargain alerts; and added the **Supermarket leaflets** tab in `/shopping`.
- Smart Shopping Lists & Cheapest-Shop Optimizer: added `shopping_lists` and `shopping_list_items` (`20261127140000_shopping_lists`) with optional `Event` linking, reusable templates, list cloning (including automatic cloning on `POST /events/:id/next-occurrence`), event-history seeding (`POST /shopping-lists/:id/seed-from-event`), `CHILD` item-request mode without price exposure, product-merge FK migration, account-scoped `decimal.js` cheapest single-shop and 2-shop split optimization (`GET /shopping-lists/:id/optimize`), automatic Event assignment & `PURCHASED` check-off on receipt capture/classification (`shoppingListId` on `POST /receipts` and offline outbox), and `/shopping` web UI.
- Recurring events & pre-event seasonal planning: extended `events` (`20261127120000_recurring_events`) with `NONE`/`MONTHLY`/`YEARLY` recurrence, fixed calendar date and offline Gregorian Easter (*Veľká noc* + offset days) rules, configurable planning `leadDays` (e.g. 45 days before Christmas), and `series_id` grouping; added `GET /events/upcoming`, `GET /events/:id/historical-items` (account-scoped ranked products from prior occurrences with net post-Clubcard prices), and audited `POST /events/:id/next-occurrence` (inheriting recurrence, budget, duration, and tags); and updated **Events** (recurrence editor, upcoming strip, Prepare next occurrence, historical items table) and **Dashboard** (dismissible seasonal planning banner).
- Receipt-item discount attribution (Tesco Clubcard & end-of-receipt discounts): added `receipt_item_discount_allocations` (`AUTO_INLINE`, `AUTO_PROPORTIONAL`, `MANUAL`) without mutating raw eKasa `total_price`; automatic inline discount linking during receipt processing; audited endpoints (`PUT/POST/DELETE /receipts/:id/discounts/:discountItemId/...`) for proportional cent-conserving splits and manual per-item discount assignment; net post-discount effective prices across normalized unit prices, Product Price History, Personal Inflation, Advanced Analytics, Price Alert checks, Event spend, and zero-sum Reports breakdowns; and an interactive **Allocate discount** dialog on receipt details.
- Multi-model AI fallback, periodic Inbox re-checking, manual Inbox AI trigger, and configurable AI batch size: support up to 10 comma-separated fallback models (e.g. `gemini-2.5-flash, gemini-2.5-flash-lite`) with automatic failover on `429`/`5xx`/timeout/unknown-model/truncated responses (failing fast on `401`/`403`) and per-model **Test connection** reporting; configurable **Items per AI call** (`1`–`100`, default `100`) with pre-deduplication and scaled `max_tokens`/timeouts; durable periodic retries (`aiRetryAfter`) for transiently failed `UNKNOWN_PRODUCT` Inbox items with configurable **Periodic Inbox re-check** interval (`5`–`1440` minutes, default `60`, or `0` to disable); and manual **Check Inbox now** / **Check Inbox with AI** triggers (`POST /settings/ai/check-inbox`, `POST /inbox/ai-check`) that preserve user-dismissed suggestions.
- Multi-cadence recurring budgets and Budgets UI redesign: support Daily, Weekly (ISO Monday–Sunday), Monthly, and Yearly recurring and one-time budgets (`category_budgets` migration, `GET /budgets`, `/budgets/overview`, `/budgets/averages`), multiple concurrent cadences per category, optional overall household spending limits (`categoryId: null`), 3-level parent-category spend rollup with independent child budgets and deduplicated KPIs, single-period overrides and effective-dated forward edits/stops, automatic recurring monthly budget resolution in Spending Predictions, and a Utilitarian Budgets UI with cadence tabs, period stepping, pace-marked progress bars, unbudgeted spending discovery, 3-month household averages, and cross-cadence limit previews.
- PWA offline receipt capture (Slices 1–3): Offline Capture Mode on `/upload` using a non-secret per-user payment metadata cache (cleared on logout/`401`), a code-only IndexedDB outbox with automatic reconnect sync (`online`, `visibilitychange`, startup, and **Sync now**) backed by `Idempotency-Key` on `POST /receipts` and `POST /receipts/image` (`receipts.idempotency_key`), upgraded multi-pass on-device photo QR decoding with immediate retake alerts (zero photos stored), native **Take photo** (`capture="environment"`) + live scanner flashlight toggle, build-stamped Service Worker cache versioning, and iOS/Android PWA shell banners.
- PWA offline receipt capture current-state audit and phased implementation proposal (offline capture mode, non-secret on-device payment metadata cache, code-only IndexedDB outbox with `Idempotency-Key` sync, immediate retake prompt on unreadable photos, and Android/iOS support) in `docs/proposals/pwa-offline-capture-plan.md`.
- Draft post-`0.3.0` Business Analyst product roadmap proposal (`docs/proposals/post-0.3.0-product-roadmap-proposal.md`, pending review and prioritization).

### Changed

- Prepared repository for public release: rewrote `README.md` with adaptive light/dark UI previews and regional Slovakia eKasa scope, consolidated Nginx, TrueNAS, and Tailscale+Caddy (OMV) deployment documentation into `deploy/README.md`, made Caddy and OMV hostnames env-driven via `MONET_DOMAIN` and `TS_HOSTNAME` in `monet.yaml` and `{$MONET_DOMAIN}` in `deploy/Caddyfile` (with backward-compatible `TS_TAILNET` fallback), switched CI service containers and Compose datastore defaults from login-gated `registry.redhat.io` images to public `postgres:16` and `redis:7`, and updated package manifests to `AGPL-3.0-only`.
- Refactored the top-right user menu into a compact `UserMenu` component with a single cycling Appearance icon button (`System` → `Light` → `Dark`), moved voluntary password changes for `ADMIN` and `ADULT` users into **Settings → Access → Change password** (embedded left-aligned panel), and kept **Change password** only (with no Settings link) in the menu for `CHILD` users.
- Merged **Receipts** into **Transactions** in the web UI: booked receipts now live in the **Ledger** tab with a receipt indicator, `NEEDS_REVIEW` badge, and **Source** filter (`GET /transactions?source=RECEIPT|MANUAL` with `receiptStatus`), while non-booked receipts (`NEW`, `PROCESSING`, `NEEDS_REVIEW` awaiting account, `FAILED`, `DUPLICATE`) live in a dedicated **Unbooked receipts** tab (`GET /receipts?unbooked=true`, with `/receipts` redirecting there); clicking a receipt-backed ledger row opens the unified detail screen combining payment correction, transaction tags, soft-delete, and receipt items; promoted **Budgets** into the freed phone bottom-dock slot.
- Optimized GitHub Actions CI cost and speed: consolidated changelog, lockfile `npm audit` (without redundant `npm ci`), deployment bundle checks, and changed-path detection into a single `preflight` job; skipped heavy tests, `local-compose`, and image builds on docs-only changes and Draft PRs (with `ready_for_review` and `workflow_dispatch` triggers); added a fast container-free `test-web` job for web-only PRs; removed unused QEMU setup; shared Docker Buildx GitHub Actions layer cache (`type=gha`) + Dockerfile npm cache mounts between `local-compose` and `build-images`; switched unit tests to Vitest `vmThreads`; protected `main` builds from `cancel-in-progress`; and grouped Dependabot minor/patch and Actions updates.

### Removed

- Removed internal drafts, personal references, and redundant/outdated deployment guides (`plan.md`, `copilot.md`, `.bobignore`, `deploy.md`, `deploy-nginx.md`, `deployment-plan.md`, `deploy/compose.yaml`, `deploy/compose.truenas-public.yaml`, and `docs/proposals/`).

### Security

- Enforced a 1 MiB bounded streaming response cap on AI provider completions (`apps/api/src/ai/ai-provider.ts`), extracted the inline theme script to `/theme-init.js` to enforce a strict `Content-Security-Policy` in `apps/web/nginx-spa.conf`, added `Strict-Transport-Security` to Nginx and Caddy templates, separated `POSTGRES_ADMIN_PASSWORD` from `MIGRATOR_DB_PASSWORD` in `monet.yaml`, and pinned `tailscale/tailscale:v1.104.7`.
- Prevented stale OS package caches in `build-images` CI runs: added a daily `OS_PATCH_DATE` BuildKit arg ahead of `microdnf upgrade -y` (`apps/api/Dockerfile`) and `dnf upgrade -y` (`apps/web/Dockerfile`) alongside `pull: true` (and `MONET_BUILD_SHA` for the web build) so published `main` images always pull fresh Red Hat UBI 9 security updates (resolving Trivy `sqlite-libs` HIGH findings) while keeping Stage 1 dependency/build caches warm.
- Upgraded `rclone` in `apps/api/Dockerfile` from `1.74.3` to `1.76.0` (resolving 2 CRITICAL and 30 HIGH Trivy findings), enabled blocking Trivy scans (`exit-code: '1'`, `ignore-unfixed: true`, `HIGH,CRITICAL`) in `build-images`, and pinned all Docker and Trivy GitHub Actions to full commit SHAs.

## [0.3.0] - 2026-11-26

### Added

- Advanced Analytics (`GET /reports/analytics`, `#166`, `#162`) with monthly savings rate & emergency fund runway, cross-shop shared household basket comparison, YoY category trends, exact Volume-vs-Price spend decomposition, and Reports → Advanced analytics UI.
- Spending Predictions (`GET /reports/predictions`, `#165`) with offline recurring expense detection, loan monthly obligation tracking, current-month budget pacing (`ON_TRACK` / `AT_RISK` / `OVER_BUDGET`), forward 1–6 month cash-flow forecast with confidence ranges, and Reports → Spending predictions UI.
- Per-product and per-category Price Alerts (`price_alert_rules`, `/price-alerts/rules`, `/price-alerts/triggers`, `#164`) supporting ceiling (`MAX_PRICE`), bargain target (`MIN_PRICE`), directional `%` change, and `MUTE` rules with Product → Category → Global Settings precedence, Reports → Price alerts UI, and quick alert setup from product price history.
- Personal Inflation Index (`GET /reports/inflation`, `#163`) with expenditure-weighted Laspeyres household basket calculation, monthly price index trend (`Base = 100.0`), category inflation breakdown, top drivers and price drops, basket coverage %, and Reports → Personal inflation UI.
- Business requirements and implementation plan for MVP4 (Personal Inflation Index, Price Alerts, Spending Predictions, and Advanced Analytics, `#162`–`#166`) in `docs/proposals/mvp4-inflation-alerts-predictions-analytics-plan.md`.
- Net Worth reporting (`GET /reports/net-worth`, `#161`, `#158`) with current Assets vs. Liabilities breakdown, monthly historical trend across all six account types, historical ECB rate conversion with missing-rate reporting, and a Dashboard Net Worth summary card linking to Reports.
- Loan liability accounts (`LOAN`, `#160`) with optional loan terms, payoff progress display, and atomic split repayments (`POST /accounts/:id/loan-payments`) separating principal transfers from interest/fee expenses.
- Investment accounts (`INVESTMENT`, `#159`) with offline market valuation adjustments (`BalanceAdjustmentKind.VALUATION`), net invested vs. unrealized gain/loss display, and receipt/card booking restrictions.
- Implementation proposal for MVP3 (Investments, Loans, and Net Worth, `#158`–`#161`) in `docs/proposals/mvp3-investments-loans-net-worth-plan.md`.
- Bank statement CSV import (`#157`) with built-in SLSP (George) and Revolut presets, generic column mapping, 1-to-1 auto-matching against existing eKasa receipts and transactions, optional closing balance reconciliation, and export documentation.
- Credit card liability accounts (`CREDIT_CARD`), credit card payment instruments, negative opening balances, owed/credit balance status, and a same-currency Pay statement transfer workflow.
- Account-scoped debit cards (`payment_instruments`) with multi-holder associations and optional payer tracking across manual expenses, templates, receipts, payment corrections, and Inbox decisions.

### Fixed

- Force PostgreSQL session `timezone=UTC` in `PrismaService` (`-c timezone=UTC`) so `@prisma/adapter-pg` offset-free UTC `Date` parameters are stored at the exact UTC instant when PostgreSQL runs with `TZ=Europe/Bratislava` (preventing 1–2 hour timestamp shifts on `TIMESTAMPTZ` columns such as `refresh_tokens.expires_at`); matched CI PostgreSQL `TZ=Europe/Bratislava` and updated `AGENTS.md` to require running `npm run test:e2e` before every push.
- Hardened eKasa receipt lookups (`#85`, `#131`): `parseEkasaResponse()` now validates the `returnValue` envelope before the `receipt` payload so `receipt: null` and non-zero `returnValue` responses with partial objects cleanly resolve as `FS_NOT_FOUND` (creating a `FAILED_IMPORT` Inbox item and counting toward batch `notFound`) instead of `JSON_PARSE_ERROR`; `EkasaClient` also maps HTTP `410 Gone` to `FS_NOT_FOUND` and enforces its 5 MB response cap while streaming chunks instead of buffering unbounded upstream bodies in RAM.

### Security

- Hardened OMV, TrueNAS, and local Compose stacks (`#42`, `#43`, `#44`): added Redis `--maxmemory 96mb --maxmemory-policy noeviction` across all stacks, applied PostgreSQL `shared_buffers=128MB` and `max_connections=50` on official `postgres:16` stacks, aligned `deploy/compose.yaml` with `monet.yaml` (fixing missing `TS_SOCKET`), enforced Caddy API request body size limits (`16MiB` / `1501MiB` batch) and container healthchecks/privilege restrictions, added baseline browser security headers (`X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy` with `camera=(self)`) to Caddy and Nginx, and added production-only `npm audit --omit=dev --audit-level=high` gating in CI.

## [0.2.0] - 2026-11-26

### Added

- Publish moving `dev` API and web container tags on every green build on `main` (after `local-compose` passes) for staging installs.
- Optional Gemini AI provider support (`GEMINI_API_KEY` or saved Settings key) for receipt product suggestions and an administrator connection test action in Settings → AI.
- Publish matching API and web image tags for GitHub releases, with a stable channel for TrueNAS updates.
- Administrator setup for AI provider API keys in Settings, with encrypted storage and key replacement and removal.
- Account-scoped income sources for transactions and templates, with month comparisons and CSV for household income and receipt product groups.
- Approved Utilitarian UI design with light and dark desktop and phone mockups, floating quick add for receipts and transactions, and a full-app migration plan.
- Optional shared catalogue sync with three-way previews, local conflict choices, file import and export, and review through catalogue pull requests.
- Resumable historical receipt batches with on-device QR decoding, selected server retries, durable submission, and ranked product decisions.
- Account balance defaults, record-only transactions and receipts, and audited reconciliation against the ledger at the end of a selected date.
- Three-step manual transactions with remembered accounts and categories, household templates, and foreign-currency details under More.
- Floating capture menu, receipt payment status and correction, and direct recovery actions for duplicate, unreadable and mismatched receipts.
- Shared receipt classification from capture, Inbox and receipt details, with product search, in-place creation, scoped mapping previews and explicit AI approval.
- Receipt workflow diagrams for capture, booking, batch import, item breakdown, and product linking, with proposed flows aligned to the Product Owner’s decisions.
- Proposal for a mobile-first capture and classification workflow, with a catalogue shared through Git, a user menu with a leaner main navigation, account ownership and access levels, balance control for imports, a large receipt photo batch flow, and an assessment of multiple households on one server.
- Monthly household budgets in EUR with category spending and remaining amounts.
- Product price history and shop comparisons using shelf prices and prices per kilogram, litre or piece.
- Optional AI product suggestions from OpenAI, Azure OpenAI, or a local provider, with administrator setup and approval in the Inbox.
- Daily and manual encrypted PostgreSQL backups, verified Google Drive copies, and administrator download and recovery controls.
- Dashboard and reports with EUR totals, spending breakdowns, combined filters, and CSV export.
- Historical receipt photo batches with live progress, automatic resume after eKasa pauses, per-photo results, and review in the Inbox.
- Grouped Inbox decisions, bulk resolution, duplicate review, and configurable price warnings.
- Photo and camera receipt import, including HEIC photos, with upload access for children and Inbox actions for adults to finish processing.
- Events with EUR budgets, assigned spending, and details for transactions and receipt items. Reusable tags for events, transactions, and receipt items.
- Background queues for receipt recovery and scheduled maintenance, with permanent failures shown in administrator settings.
- A development OpenAPI document for the API.
- CI coverage for offline operation, financial audit logging, and changelog entries.

### Changed

- Allow Dependabot dependency and workflow update pull requests to pass CI without a new `CHANGELOG.md` entry.
- Batch and deduplicate pending receipt item AI suggestions (up to 20 unique items per API call) to reduce provider request volume.
- Moved Catalogue, budgets, events, tags, and administration to the Utilitarian UI. Removed Vuetify and added recovery for an open tab with stale build assets.
- Moved receipt capture, payment correction, receipt history, batch imports, and Inbox decisions to the Utilitarian UI.
- Redesigned Dashboard and Reports with month controls, cash flow, income and receipt purchase comparisons, and scoped CSV downloads. Accounts and the transaction editor now support named income sources.
- Moved the ledger and account screens to the Utilitarian UI, with a desktop table, phone list, shareable filters and paging, dated balance reconciliation, and the three-step transaction editor.
- Introduced the Utilitarian desktop rail, phone dock, quick add, and sign-in screens. The appearance preference now applies to browser chrome and both generations of screens.
- Put the Inbox count and user menu in the app bar, daily navigation in a mobile bottom bar, and household and catalogue settings under Settings.
- Administrators can edit user roles, languages and statuses, and rename or deactivate persons in Settings.
- Updated the architecture guide and diagrams for current workflows and all persisted entities, with PNG previews for every page.
- Pending schema upgrades on populated databases require a verified encrypted checkpoint.
- Documented the TrueNAS Web UI shortcut and added a portal example for hand-edited Custom Apps.
- Moved daily ECB exchange-rate refreshes into the shared queue.
- Documented the OMV memory budget and how to measure it on the host.

### Fixed

- Keep manual classification in place when an AI suggestion arrives, and hide suggestions when the provider is off.
- Let simultaneous imports of the same receipt complete while keeping a single booked expense.
- Keep transaction header actions within the mobile viewport.
- Historical receipt imports open a trackable job before photo upload and can resume an interrupted upload from batch history.

### Security

- Enforced joint account ownership and four access levels across ledger and receipt data, with private transfer destinations, redacted transfers, and audited administrator recovery.
- Updated build and test dependencies flagged by the lockfile audit.

[Unreleased]: https://github.com/awesomnest/monet/compare/0.4.1...HEAD
[0.4.1]: https://github.com/awesomnest/monet/compare/0.4.0...0.4.1
[0.4.0]: https://github.com/awesomnest/monet/compare/0.3.0...0.4.0
[0.3.0]: https://github.com/awesomnest/monet/compare/0.2.0...0.3.0
[0.2.0]: https://github.com/awesomnest/monet/releases/tag/0.2.0
