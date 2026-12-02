# Proposed read-only food service contract for DALI

Status: proposal only, pinned source audit `a127ba4d47def1d58e4bb43ee2ea31267581ace9`. This document does not add an authenticated endpoint. Existing user JWTs are not suitable as DALI service credentials because they grant adult finance operations.

## Required authorization boundary

Add a dedicated service principal with independently revocable credentials, limited to a named `food.read` scope. The global guard must reject service principals at every existing user route, regardless of the user role in the token. Only explicitly marked service routes may accept them. Token material must be stored as a verifier, shown once, rotated and audited without recording its value. Do not reuse the interactive login endpoint or a household user ID.

## Versioned API proposal

All routes below are new and must remain disabled until implemented and tested.

| Route | Allowed output | Paging and correction contract |
|---|---|---|
| `GET /api/v1/service/food/capabilities` | contract version, enabled capabilities, page limits | No finance data |
| `GET /api/v1/service/food/catalogue?cursor=` | product and variant stable UUIDs, names, brand/category food labels, package unit/size, mapping identifiers and updated/deleted state | Opaque cursor, deterministic ordering, update and deletion tombstones |
| `GET /api/v1/service/food/purchases?cursor=` | receipt line UUID, receipt UUID, line version, product/variant UUID, food classification, quantity and unit, merchant label/ID, purchase date, updated/deleted state | Opaque cursor, overlap-safe change feed; correction or deletion uses same line ID and incremented version |
| `GET /api/v1/service/food/prices?productId=&cursor=` | product UUID, comparable unit price, currency, unit, package size, purchase date, coverage count/window | Bound page size and explicit unknown or incomparable marker |
| `GET /api/v1/service/food/offers?cursor=` | offer UUID, product/variant UUID, merchant, currency, unit, package size, promotion price, validity, loyalty terms, updated/deleted state | Opaque cursor and tombstones |

Never include account, transaction, payer, beneficiary, receipt raw JSON, receipt images, total amount, VAT, payment instrument, shopping list, financial identifiers, or user profile data. The service must classify a line as food before exposing it; unknown classifications are omitted. Stable IDs are the existing UUIDs. A page response should include a snapshot watermark and `nextCursor`; a cursor advances only after clients durably process a page. Corrections and deletions require tombstones because the current list endpoints have only page-number pagination and cannot support reliable incremental sync.

## Source audit

The existing routes are `GET /api/v1/products`, `GET /api/v1/products/:id/price-history`, `GET /api/v1/receipts`, `GET /api/v1/receipts/:id`, and `GET /api/v1/leaflets/offers`. They are protected by the global Bearer JWT user guard and `ADMIN`/`ADULT` roles. Product and receipt lists use page/pageSize (maximum 100), while offers are filtered by active date and merchant/product. Receipt views include financial fields, and price history is derived from receipt items. No scoped service principal or change feed is present at the pinned revision. These routes must not be used by DALI.

Implementation must add contract fixtures, guard tests proving service tokens cannot call finance routes, schema allowlist tests, cursor/replay tests, revocation tests, and generated OpenAPI evidence. Verify against a supported MONET instance before enabling DALI live sync.
