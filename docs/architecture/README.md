# MONET solution architecture

The current views describe repository commit `0ef8a8e`. The target views propose logical ownership and in-process contracts within the existing NestJS application and PostgreSQL transaction boundary. Open individual PNGs below or open the editable source in diagrams.net. [Draw.io source](solution.drawio) · [Project overview](../../README.md)

| Draw.io page | Use | Preview |
| --- | --- | --- |
| 1 · Current application | Locate API modules, in-process workers, shared persistence and direct dependencies. | [PNG](png/current.png) |
| 2 · Target context map | Identify bounded contexts, model ownership and the direction of model dependencies. | [PNG](png/contexts.png) |
| 3 · Target application contracts | Locate the behavior and services that would implement the boundaries. Service names describe logical in-process contracts. | [PNG](png/contracts.png) |
| 4 · Current receipt import | Trace synchronous QR and photo uploads, queued historical batches, duplicate handling and expense booking. | [PNG](png/receipt-flow.png) |
| 5 · Exchange rates and categories | Trace scheduled ECB ingestion, dated Ledger conversions and category assignment. | [PNG](png/ledger-rates-categories.png) |
| 6 · Background jobs and recovery | Locate durable work, Redis dispatch, provider calls, encrypted archives and restore. | [PNG](png/background-work.png) |
| 7 · Current data model | Find all persisted models, their PostgreSQL tables and selected foreign keys. | [PNG](png/data-model.png) |

Pages 1 and 3–6 use ArchiMate 4. Page 2 uses Evans's DDD context mapping conventions and points from upstream model supplier to downstream consumer. Page 7 uses arrows from the model holding a foreign key to the referenced model. [ArchiMate 4 specification](https://publications.opengroup.org/c260) · [DDD reference](https://www.domainlanguage.com/ddd/reference/)

## Export diagram previews

Every change to `solution.drawio` requires a fresh PNG export of every page. Include the Draw.io changes and refreshed `png/` exports in the same pull request. Keep the preview table in page order and remove exports for pages that were deleted.

In Draw.io, select each page and choose **File → Export as → PNG**. Export the diagram contents at 200% zoom with a 24-pixel border and an opaque light background. Turn off **Include a copy of my diagram**. Save each PNG with the filename from the preview table. For a new page, use its Draw.io page ID as the filename stem.

To export all pages at once, run the following from the repository root with the Draw.io Desktop CLI on your `PATH`. The command uses options available in Draw.io Desktop 32.7.4. [Draw.io Desktop releases](https://github.com/jgraph/drawio-desktop/releases)

```bash
python3 - <<'PY'
from pathlib import Path
import subprocess
from xml.etree import ElementTree

source = Path("docs/architecture/solution.drawio")
exports = source.parent / "png"
exports.mkdir(exist_ok=True)

for index, page in enumerate(ElementTree.parse(source).findall("diagram"), start=1):
    output = exports / f"{page.attrib['id']}.png"
    subprocess.run(
        ["drawio", "--export", "--format", "png", "--page-index", str(index),
         "--scale", "2", "--border", "24", "--theme", "light",
         "--output", str(output), str(source)],
        check=True,
    )
PY
```

On headless Linux, prefix the `python3` command with `xvfb-run -a`. Open the exported images and check that each preview matches its page and that labels and connectors are visible.

## Runtime and deployment

The Vue 3 PWA calls the NestJS API under `/api/v1` on the same origin. The global guard checks access tokens and controller roles. The API uses the restricted `app` database role and a shared Prisma schema for financial records, review decisions, settings and audit. A one-off migration service prepares roles and applies schema changes before the API starts. [App module](../../apps/api/src/app.module.ts) · [Auth guard](../../apps/api/src/auth/auth.guard.ts) · [Prisma schema](../../apps/api/prisma/schema.prisma) · [Compose base](../../deploy/compose.base.yaml)

Redis holds BullMQ job state and the login and eKasa throttling counters. The API process starts one worker per queue, with a global concurrency of one for each queue across API instances. Readiness checks PostgreSQL, Redis and the workers. [Queue service](../../apps/api/src/queues/queue.service.ts) · [Readiness endpoint](../../apps/api/src/health/health.controller.ts)

| Deployment | Browser entry point |
| --- | --- |
| Local Compose | Loopback HTTP through the web container to the UI and API. [Local Compose](../../compose.yaml) |
| Nginx | Host Nginx terminates TLS and routes the UI and API to loopback-published containers. [Nginx deployment](../../deploy/README.md#nginx-server) |
| TrueNAS | An external reverse proxy forwards the browser origin to the Custom App's HTTP gateway. [TrueNAS deployment](../../deploy/README.md#truenas-custom-app) |
| OpenMediaVault | Caddy shares the Tailscale sidecar's network and routes to the web and API containers. [OMV stack](../../monet.yaml) |

## Persisted entities

The inventory follows the current Prisma schema. The Draw.io data model page shows the 24 models at commit `0ef8a8e`. The table names follow the schema's `@@map` declarations. [Prisma schema](../../apps/api/prisma/schema.prisma) · [PostgreSQL migrations](../../apps/api/prisma/migrations)

| Area | Prisma model | PostgreSQL table | Responsibility |
| --- | --- | --- | --- |
| Identity and household | `User` | `users` | Login identity, credentials, role, locale and account status. |
| Identity and household | `Person` | `persons` | Household member who can own an account or be a beneficiary. Optionally links to one `User`. |
| Identity and household | `RefreshToken` | `refresh_tokens` | Hashed rotating token for a `User`. The family ID supports revocation after token reuse. |
| Ledger and rates | `Account` | `accounts` | Opening balance, currency and optional `Person` owner. The current balance is derived from bookings. |
| Ledger and rates | `Transaction` | `transactions` | Income, expense or transfer booked to an `Account`, with a second account for transfers. Stores original, account and EUR amounts. |
| Ledger and rates | `ExchangeRate` | `exchange_rates` | Cached ECB publication in currency units per EUR, keyed by currency and date. |
| Receipts | `Merchant` | `merchants` | Seller identity, including its company registration number (IČO) when available. |
| Receipts | `MerchantLocation` | `merchant_locations` | Store keyed by `Merchant` and normalized address. |
| Receipts | `Receipt` | `receipts` | eKasa evidence, import status and payment details. Tracks the importing `User` and optional merchant, store, batch item and canonical receipt links. |
| Receipts | `ReceiptItem` | `receipt_items` | Original line evidence and reviewed amount. Can link to a product, variant, beneficiary and event. |
| Receipts | `ReceiptImportBatch` | `receipt_import_batches` | Historical import started by a `User` for a paying `Account` and optional beneficiary. |
| Receipts | `ReceiptImportBatchItem` | `receipt_import_batch_items` | Per-photo slot with filename, pending UID, outcome and resume time. Can have one linked `Receipt`. |
| Product catalogue | `Brand` | `brands` | Reusable brand name for products. |
| Product catalogue | `Category` | `categories` | Bilingual category tree used by products and manual transactions. |
| Product catalogue | `Product` | `products` | Catalogue identity, optional brand and category, and default unit. |
| Product catalogue | `ProductVariant` | `product_variants` | Product size and unit, with an optional barcode. |
| Product catalogue | `ItemMapping` | `item_mappings` | Maps a normalized receipt item name to a product and optional variant. An optional merchant scopes the mapping. |
| Budgets | `CategoryBudget` | `category_budgets` | Household spending limit in EUR for one calendar month and category. |
| Events and tags | `Event` | `events` | Spending group with an optional date range and budget in EUR. |
| Events and tags | `Tag` | `tags` | Reusable label with a case-insensitively unique active name. |
| Events and tags | `TagAssignment` | `tag_assignments` | Links a `Tag` to a transaction, receipt line or event by target type and ID. |
| Review and operations | `InboxItem` | `inbox_items` | Typed review task, including AI suggestions and unreadable uploads. Records the subject, payload, status and optional resolving `User`. |
| Review and operations | `Setting` | `settings` | Keyed JSON configuration for features such as price warnings and AI provider selection. |
| Review and operations | `AuditLog` | `audit_logs` | Append-only action history with actor and subject identifiers and before/after snapshots. |
| Review and operations | `Backup` | `backups` | Local verification, cloud upload and restore state for an encrypted archive stored on disk. |

- A receipt expense uses a unique `Transaction.receiptId` and requires a paying account. Event assignment for receipt spending lives on `ReceiptItem`. [Receipt booking constraint](../../apps/api/prisma/migrations/20261123210000_lock_receipt_account_on_booking/migration.sql) · [Event constraints](../../apps/api/prisma/migrations/20261123200000_events_and_tags/migration.sql)
- `TagAssignment` and `InboxItem` use application-level type and ID references for their subjects. PostgreSQL enforces `TagAssignment.tagId` and `InboxItem.resolvedBy` as foreign keys. `AuditLog` records its actor and subject identifiers as values. [Tag service](../../apps/api/src/tags/tags.service.ts) · [Inbox service](../../apps/api/src/inbox/inbox.service.ts) · [Audit service](../../apps/api/src/audit/audit.service.ts)
- The `Currency` enum supplies supported currency codes. Uploaded receipt photos are decoded in memory, and the importer keeps the decoded UID or unreadable-file metadata. AI suggestions are `InboxItem` records, and restore requests are tracked on `Backup`. [Receipt importer](../../apps/api/src/receipts/receipts.service.ts) · [Batch importer](../../apps/api/src/receipts/receipt-batch.service.ts) · [Backup service](../../apps/api/src/backup/backups.service.ts)

## Current workflows

### Receipt import and review

- **Single receipt.** `POST /api/v1/receipts` accepts QR text and `POST /api/v1/receipts/image` decodes a single photo in memory. Adults and administrators supply an active EUR account. Children can submit a single receipt without an account and receive a limited status response. Unreadable QR uploads can open an Inbox task with sanitized file metadata. [Receipt controller](../../apps/api/src/receipts/receipts.controller.ts) · [Photo upload tests](../../apps/api/test/receipt-upload.e2e-spec.ts)
- **Historical batch.** The client first calls `POST /api/v1/receipts/batch/start` for a job ID and then streams photos to `POST /api/v1/receipts/batch?jobId=…`. MONET discards the image bytes after decoding and stores the per-photo UID or failure in PostgreSQL. A repeat upload returns the same job ID and keeps the original items. Redis dispatch follows the database commit. The uploader can reopen the job from history, track its pause or progress and follow failed items to Inbox review. Daily limits and temporary eKasa blocks set a resume time on the item. [Batch controller](../../apps/api/src/receipts/receipt-batches.controller.ts) · [Batch service](../../apps/api/src/receipts/receipt-batch.service.ts) · [Batch tests](../../apps/api/test/receipt-batch.e2e-spec.ts)
- **Shared import.** Receipts claim or deduplicate the UID before translating eKasa evidence. The import transaction saves receipt lines, review tasks, audit, any expense and the corresponding batch outcome. An accountless receipt opens an `ACCOUNT_REQUIRED` task. A duplicate candidate references its canonical receipt. When a reviewer explicitly keeps the candidate as a separate receipt, it uses its own receipt ID for booking and the canonical UID lookup stays intact. [Receipt service](../../apps/api/src/receipts/receipts.service.ts) · [Receipt integration tests](../../apps/api/test/phase2.e2e-spec.ts)
- **Inbox decisions.** Adults and administrators resolve or dismiss review tasks. Choosing a paying account commits the receipt edit, linked expense, decision and audit together. Reprocessing retries a failed lookup or reapplies stored evidence. It reuses any linked expense and keeps unchanged line IDs, event and tag assignments, and reviewed amounts. Raw eKasa JSON stays in Receipts and is excluded from normal responses and audit snapshots. [Inbox service](../../apps/api/src/inbox/inbox.service.ts) · [Inbox integration tests](../../apps/api/test/inbox.e2e-spec.ts)

### Reporting

The dashboard, reports and CSV export read booked EUR income and expenses. Receipt lines allocate booked spending by product category, beneficiary and event. Reviewed line amounts feed the breakdowns and any difference from a receipt's booked total goes into the uncategorized amount. Tags can filter transaction, line or event assignments. Dashboard totals, counts and current balance share a PostgreSQL `RepeatableRead` snapshot. The balance uses the latest cached ECB rate as of today and reports any currencies missing a rate. [Report query](../../apps/api/src/reporting/report-query.ts) · [Reporting service](../../apps/api/src/reporting/reporting.service.ts) · [Reporting tests](../../apps/api/test/reporting.e2e-spec.ts)

Account owners manage named income sources under `/accounts/:id/income-sources`. Account writers can assign active sources to income and income templates. The nullable account-scoped reference preserves existing bookings and archived source history. Changing accounts clears the previous source unless the request selects an active source on the new account.

`GET /reports/comparison` and `GET /reports/comparison/export` compare income sources or receipt purchases by product category over two calendar windows in one repeatable-read snapshot. The current month and previous month use the same elapsed day count, bounded by the shorter month. For a past month both windows use the full month. Filters and product drill-downs use the same readable account scope and receipt allocation as the overview, and export includes both exact date windows and signed EUR differences. [Comparison query](../../apps/api/src/reporting/reporting.dto.ts) · [Source assignments](../../apps/api/src/accounts/income-sources.service.ts)

### Background work

At startup the queue service looks for stale single receipts and dispatches pending batch items, backup operations and eligible Inbox items. The latter three are also checked every 30 seconds. PostgreSQL holds their pending state and the queue uses stable job IDs to redispatch work after a Redis interruption. Terminal queue failures appear in administrator settings. All schedules below use `Europe/Bratislava`. [Queue service](../../apps/api/src/queues/queue.service.ts) · [Queue tests](../../apps/api/test/queues.e2e-spec.ts)

| Queue | Work and retry identity |
| --- | --- |
| `receipts` | Recover stale single receipts by receipt ID and update timestamp. Import historical photos by batch item ID. |
| `ai` | Classify an open unknown product by Inbox item ID and AI settings revision, when a provider is enabled. |
| `backup` | Create a daily backup at 03:00. Manual and scheduled creation use a backup ID, and restores use a restore request ID. Clean up expired refresh tokens at 04:00. |
| `exchange-rates` | Refresh the ECB cache at 16:30 and on API startup outside tests. Ledger can continue to use stored rates while offline. |

**AI suggestions.** AI is disabled by default. A configured provider receives the receipt line's raw item name and merchant name as its only receipt data. The worker validates the response, rechecks the Inbox item and settings revision, and records a suggestion for review. Accepting a suggestion uses the Inbox's catalogue and receipt operations. An unusable response or terminal provider failure leaves the manual task available. The settings row holds any administrator-saved key encrypted with a key derived from the API's `JWT_SECRET` and bound to the provider and endpoint. Its replacement or removal advances the same revision the worker checks. The API environment supplies a fallback when there is no saved key. [AI worker](../../apps/api/src/ai/ai-suggestions.service.ts) · [Provider settings](../../apps/api/src/ai/ai-settings.ts) · [AI setup](../../README.md#enable-ai-product-suggestions)

**Backup and restore.** The backup worker reads PostgreSQL with `pg_dump`, encrypts and verifies the archive on mounted storage, then optionally uploads and verifies an encrypted Google Drive copy via rclone. Administrators can download a verified local archive or request a restore into a separate, empty PostgreSQL database. The packaged CLI also restores from a saved archive. The deployment migration job requires a verified local checkpoint before applying pending migrations to a populated database. [Backup service](../../apps/api/src/backup/backups.service.ts) · [Migration entry point](../../apps/api/scripts/deploy-migrate.mjs) · [Backup and recovery guide](../../deploy/backup-restore.md)

## Model boundaries

| Bounded context | Model and rules it owns | Repository evidence and target implications |
| --- | --- | --- |
| Identity & User Management | Login principal, credentials, roles, bootstrap and refresh sessions. The current application is its own identity provider. | [Auth](../../apps/api/src/auth) and [Users](../../apps/api/src/users) share the User model. User Management owns the role and account lifecycle. Each consuming context still owns its operation-specific authorization. |
| Household Persons | A person can own an account or benefit from spending. A person may optionally link to a login principal. | Person CRUD lives in [Users](../../apps/api/src/users/users.service.ts). Treat Household Persons as a candidate supporting context within the same deployment. Revisit the split after validating ownership and lifecycle with the domain owner. The authenticated actor and spending beneficiary are different roles. |
| Ledger | Accounts, transactions, bookable accounts, amount and currency rules, transfers and derived balances. | [Accounts](../../apps/api/src/accounts) and [Transactions](../../apps/api/src/transactions) share account and transaction rules. [Receipts](../../apps/api/src/receipts/receipts.service.ts) currently writes receipt-linked expenses directly through Prisma. |
| Receipts | Imported evidence, merchant and store identities, line items, receipt status, batch progress, normalized observations and line-level catalogue references. | A merchant receipt line keeps its raw name, quantity and price after mapping. [eKasa client](../../apps/api/src/receipts/ekasa.client.ts) · [Receipt parser](../../apps/api/src/receipts/ekasa-parser.ts) |
| Product Catalogue | Products, variants, brands, categories and reusable item mappings. Merchant-specific mappings take precedence over global mappings. | [Products](../../apps/api/src/products) owns catalogue operations. [Categories](../../apps/api/src/categories) manages the taxonomy shared by products and manual ledger entries. Product merge currently updates receipt lines directly. |
| Events and Tags | Event dates, budgets and spending summaries. Tags provide reusable labels with case-insensitive names. | [Events](../../apps/api/src/events) and [Tags](../../apps/api/src/tags) own their records and assignment rules. Ledger and Receipts own the financial records that carry event references. |

Treat Receipts and Product Catalogue together as the candidate core domain for price intelligence (plan §§1, 14–15). Ledger and Household Persons support it. Identity is generic. Confirm these classifications with the domain owner before using them to prioritize investment.

Model Inbox as a supporting review workflow across Receipts and Product Catalogue. It owns review-task state and delegates domain changes to the affected context. A separate bounded context would need evidence of a distinct review model and lifecycle. Reporting is a read model, AI supplies optional suggestions, and audit, queues and backups are shared application capabilities.

## Integration decisions to validate

| Boundary | Proposed contract and policy |
| --- | --- |
| eKasa → Receipts | A Receipts-owned anti-corruption layer translates external payloads and failures into receipt terms. Preserve raw evidence in Receipts and its exclusion from normal responses and audit snapshots. |
| Identity → application contexts | Authenticate and hand off a local principal ID and roles. Keep actor and beneficiary separate. An external IdP would require a decision on mapping external subjects to local users and retaining local lifecycle and role rules. |
| Identity → Household Persons | Translate a login principal to an optional reference. Keep a person valid without a login and review account-linking or deactivation effects. |
| Household Persons → Ledger and Receipts | Validate a person reference for the caller's use case. Account ownership and active-beneficiary checks can have different policies. |
| Receipts ↔ Ledger | Receipts supplies a receipt reference and expense facts. Ledger validates account eligibility and owns the idempotent booking operation. Pass the same unit of work so receipt data, the single linked expense and audit records remain atomic. Keep receipt ID as the booking identity. Reprocessing updates the existing booking. |
| Receipts ↔ Product Catalogue | Receipts supplies merchant identity and receipt-line facts. Catalogue publishes mapping resolution using merchant key and normalized name, returning product and optional variant references. Receipts owns writing those references onto lines. Preserve merge and reprocessing behavior by coordinating reference repair within the same transaction until an alternative is explicitly designed. |
| Product Catalogue → Ledger | Category IDs survive soft deletion. Ledger validates new assignments through the Catalogue's active-category lookup in the booking transaction. Existing assignments remain readable and can be retained during edits. |
| Events ↔ Ledger and Receipts | Events validates an active event reference inside the caller's transaction. Ledger and Receipts persist explicit assignments. Events reads assigned line totals and stored EUR expense amounts for its spending view. |
| Tags ↔ Events, Ledger and Receipts | Apply labels by stable target type and ID. The target write and label audit share a database transaction. Keep the ID of unchanged receipt lines during reprocessing and remove tag links for replaced lines. [Integration coverage](../../apps/api/test/phase2.e2e-spec.ts) |
| ECB → Ledger | [Exchange Rates](../../apps/api/src/exchange-rates) caches reference publications by currency and date. The [Ledger](../../apps/api/src/transactions) resolves a dated quote and stores the selected rate, date and rounded EUR value with the booking. An unavailable rate leaves BANK and MANUAL available. [Integration tests](../../apps/api/test/phase1.e2e-spec.ts) cover retries, dates, rounding and historical references. |
| Inbox → Receipts and Product Catalogue | An application workflow coordinates review and retry with context-owned operations. Preserve the task's acted-on reference and validate stale references after receipt reprocessing. Keep audit and review-state transitions aligned with each command's result. |
| AI provider → Inbox | The AI worker sends the receipt item and merchant names over HTTPS and validates the returned suggestion. PostgreSQL holds the pending review and BullMQ delivers by Inbox item and settings revision. The worker rechecks both before promoting a review task. The existing Inbox decision applies the mapping after approval. |
| Contexts → Reporting | Reporting aggregates the Ledger's stored EUR values with receipt-line categories, beneficiaries, events and tags. It reuses the Ledger's derived balance and the latest stored ECB rates. Dashboard queries share one PostgreSQL snapshot. Reporting reads the shared tables directly and exposes aggregates through the API. |

The internal contracts above are candidates for Published Language, expressed in MONET's domain terms. An Evans Customer–Supplier relationship requires an explicit agreement about downstream influence on upstream planning. Direct Prisma access and shared tables are implementation coupling. A Shared Kernel would require a deliberately shared subset of model and controlled joint changes.

## Implementation plan

1. Confirm vocabulary, ledger booking rules, taxonomy ownership and the Person/User split against the current services and integration tests.
2. Introduce a Ledger booking operation first. Move receipt-linked expense writes behind it while retaining the same Prisma transaction and audit behavior across single imports, batch items and Inbox decisions. Verify concurrent import, duplicate UID, reprocessing of booked receipts, failed lookup and account assignment. [Receipt tests](../../apps/api/test/phase2.e2e-spec.ts) · [Batch tests](../../apps/api/test/receipt-batch.e2e-spec.ts) · [Inbox tests](../../apps/api/test/inbox.e2e-spec.ts)
3. Put Catalogue lookup and reference repair behind context-owned operations, then move Inbox coordination out of the circular injection. Verify merchant precedence and global fallback, variant merges, manual remaps, retry outcomes, stale item references and transactional rollback. [Catalogue tests](../../apps/api/test/products.e2e-spec.ts) · [Inbox tests](../../apps/api/test/inbox.e2e-spec.ts)
4. Evaluate consistency, replay, compatibility and failure recovery before introducing new delivery mechanisms or deploying workers separately. Preserve atomic booking across import, recovery and review.

Use [the agent guidelines](agent-guidelines.md) when editing or implementing from these views.
