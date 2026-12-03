# Read-only food service contract for DALI

MONET exposes an opt-in food service under `/api/v1/service/food`. The API is disabled by default. The original source audit is pinned to `a127ba4d47def1d58e4bb43ee2ea31267581ace9`.

## Authorization

The service accepts a dedicated Bearer credential limited to `food.read`. A service credential is rejected on existing user and public routes. User JWTs remain for the MONET UI and administrator credential management. MONET stores a verifier and returns the credential once, when an administrator issues or rotates it. Rotation invalidates the previous credential, and revocation immediately blocks future requests. The audit trail records the administrator, principal ID, and lifecycle action.

With the feature enabled, an administrator can use these endpoints under `/api/v1/admin/service-principals/food`.

| Method and suffix | Result |
|---|---|
| `POST /` with `{"name":"DALI"}` | Create a principal and return its metadata and bearer credential |
| `GET /` | List principal metadata |
| `POST /{id}/rotate` | Return a replacement credential for an active principal |
| `DELETE /{id}` | Revoke the principal |
| `GET /categories` | List live categories with their UUID, bilingual names, parent UUID, and approval status |
| `PUT /categories/{id}` with `{"approved":true}` or `{"approved":false}` | Set approval for a live category and return `204`. Repeating the same setting has no additional effect. |

**Settings → System → DALI** discovers availability through the read-only `daliFoodServiceEnabled` field in the administrator settings response (`GET /api/v1/settings`). The category endpoints require an active MONET administrator. The database runtime role has read-only table access to the allowlist. Its approval function changes one live category and records the administrator, category ID, and before and after approval state in the same transaction.

## API version 1

All data endpoints accept `pageSize` (default 50, maximum 100). Responses use ISO dates, UTC timestamps, and strings for decimal quantities and prices.

| Route suffix | Allowed output |
|---|---|
| `GET /capabilities` | Contract version, enabled capabilities, page limits |
| `GET /catalogue?cursor=` | Product UUID, name, brand and category food labels, unit, stable variant UUIDs with package size and unit, and mapping UUIDs |
| `GET /purchases?cursor=` | Receipt line UUID, receipt UUID, line version, product and variant UUIDs, food classification, quantity and unit, merchant label and UUID, purchase date |
| `GET /prices?productId=&cursor=` | Product UUID, comparable unit price, currency, unit, package size, purchase date, coverage count and date window, comparability |
| `GET /offers?cursor=` | Offer UUID, product and variant UUIDs, merchant label and UUID, currency, unit, package size and unit, promotion price, validity dates, loyalty terms |

Catalogue, purchase, and offer rows carry `updatedAt` and `deleted`. A live catalogue row carries the complete variant and mapping lists for its product. Replace those lists when applying an update so removed entries disappear from the client. A tombstone contains only its identity, timestamp, deletion flag, and line version for purchases. The only receipt identifier released is the internal receipt UUID. Replies exclude linked financial or user identifiers, payment and shopping list information, original receipt content, totals, and VAT.

## Food eligibility and corrections

An administrator explicitly approves individual categories. An active product whose own live category is approved is eligible. Approve child categories individually. The approval covers eligible food observations across MONET accounts. Unknown or unmapped items are omitted. Purchase observations require a positive item quantity and a dated receipt in processed or needs-review status. Offers require a matched eligible product and use the existing MONET leaflet currency, EUR. Supply manual and imported leaflet prices in EUR.

Reviewed corrections and remaps preserve the existing receipt line UUID and advance its version. During source reprocessing, MONET keeps the UUID when it can match the original evidence. Evidence that can no longer be matched produces a tombstone for the old UUID and a new observation under a new UUID.

## Synchronization

Start each feed without a cursor, then persist its `nextCursor` atomically with processing the page. A response contains `items`, `snapshotWatermark`, `hasMore`, and `nextCursor`. Follow pages while `hasMore` is true. When it is false, save the cursor and poll again later. There is one cursor per feed. Treat each as opaque.

The initial pass returns the latest eligible state per identity as of its watermark. Incremental windows return the latest change per identity within the window, including tombstones. Applying a page again is safe when the client upserts by UUID, compares purchase line versions or catalogue and offer timestamps, and applies tombstones idempotently. If an identity becomes ineligible or is deleted during pagination, the initial snapshot omits it and an incremental window substitutes the current ID-only tombstone. A client should discard cached state associated with a tombstone.

Prices use a separate product-bound cursor with a nullable `nextCursor`. Prices coverage counts all qualifying observations for the requested product and gives the earliest and latest purchase dates. A changed price snapshot returns `409 FOOD_PRICE_SNAPSHOT_CHANGED`. Restart prices without a cursor and replace the incomplete snapshot.

Feed history is retained in this version. After restoring to a different database state or rotating the MONET JWT signing secret, clear the DALI cache and bootstrap each feed again. An invalid feed or price cursor returns HTTP 400.

## Deployment and verification

1. Run MONET migrations on an isolated instance using test data and HTTPS. Set `DALI_FOOD_SERVICE_ENABLED=true` and recreate the API container. Follow the [deployment guide](../../deploy/README.md) for the environment file used by your stack.
2. Sign in as an administrator and open **Settings → System → DALI**. Review the categories and approve each food category you want to share. Use **Withdraw approval** to stop sharing a category. The initial allowlist is empty on a new database.
3. Issue a named service credential for DALI and copy the token into DALI’s secret store before closing the dialog. MONET displays the token once. Rotation stops the old token immediately, so update DALI with the replacement. Revoke a credential when its client no longer needs access.
4. Verify the initial snapshot, retry of the same cursor, corrected purchase, tombstone, and credential revocation on the target MONET version before starting live sync. When recovering from a backup, keep the restored instance isolated until you revoke its restored credentials and issue replacements, then re-bootstrap the client feeds.
5. Set `DALI_FOOD_SERVICE_ENABLED=false` and recreate the API container to disable the food service and its management routes.

The development API publishes the generated contract at `/api/v1/openapi.json`. CI checks the service routes and bearer scheme. Integration tests exercise the authorization boundary, response allowlists, and sync behavior.
