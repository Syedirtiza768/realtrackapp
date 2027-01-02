# API Contracts

### Auto Parts PIM

All routes use bearer JWTs. Supply `organizationId` as a query parameter unless the table specifies otherwise.

| Route | Permission | Contract |
| --- | --- | --- |
| `GET /api/pim-operations/workspaces` | `catalog.view` | Takes no organization query. Returns `{ organizationIds }` for authorized workspaces with automotive catalog records, including legacy rows only in the configured legacy workspace. |
| `GET /api/pim-operations/products` | `catalog.view` | Filter by `q`, `source`, `production`, `partClass`, `engineCondition`, `review`, `make`, `minPrice`, `maxPrice`, `stockedFrom`, `stockedTo`, `dateAddedFrom`, `dateAddedTo` and `offset`. Returns `{ items, total, pageSize }`. |
| `GET /api/pim-operations/production` | `catalog.view` | Daily product counts by source and production type over the last 31 Pakistan calendar days. |
| `PATCH /api/pim-operations/products/:id` | `catalog.update` | Updates PIM metadata. Explicit nulls clear fields. Metadata changes reset inspection. |
| `POST /api/pim-operations/products/:id/submit` | `catalog.update` | Body `{ note }` records an inspection and submits it to a second reviewer. |
| `POST /api/pim-operations/products/:id/approve` | `pim.review.approve` | Approves a submitted inspection from another account. |
| `POST /api/pim-operations/lookup` | `pim.stock.lookup` | Body `{ organizationId, partNumber, vin? }`. Returns decoded vehicle, matches, bins, vendor-reported quantity and a truncation flag. |
| `POST /api/pim-operations/inquiries` | `pim.inquiries.receive` | Body `{ eventId, partNumber, vin? }`. Returns event ID and current matches. Same event and lookup are idempotent. A reused event ID with different lookup details returns 409. |
| `GET /api/pim-operations/inquiries` | `pim.stock.lookup` | Returns the newest 100 inquiry references for the selected organization. |
| `GET /api/pim-operations/inquiries/:eventId/matches` | `pim.stock.lookup` | Re-checks a saved inquiry against current stock within the caller’s warehouse scope. |
| `POST /api/published-listings/pim-reconciliation` | `published_listings.view` | Body `{ organizationId, storeId, skus }`, up to 25,000 SKU values and 8 MB JSON. Returns store counts by status, repeated inputs, exact SKU overlaps and mirror price, currency, marketplace and item ID. |
| `GET /api/pim-operations/stores/:storeId/drafts` | `catalog.view`, `published_listings.view` | Lists the last 50 local draft batches for the store. |
| `POST /api/pim-operations/stores/:storeId/drafts` | `catalog.update`, `published_listings.view` | Body `{ skus }`, up to 25,000 values and 8 MB JSON. Idempotently stages catalog matches and returns `{ id, stagedCount }`. |
| `GET /api/pim-operations/stores/:storeId/drafts/:batchId` | `catalog.view`, `published_listings.view` | Pages drafts with `offset` and optional `disposition`. Returns current product evidence and a review version. |
| `PATCH /api/pim-operations/stores/:storeId/drafts/:batchId/:productId` | `catalog.update`, `published_listings.view` | Body `{ disposition, note, version }` marks a draft reviewed or excluded. Stale versions return 409. |
| `GET /api/pim-operations/stores/:storeId/drafts/:batchId/:productId/sales` | `catalog.view`, `published_listings.view`, `orders.view` | Returns qualifying historical single-unit eBay order line counts, price range, median and latest order date by currency for the draft's exact SKU at the selected store. Window is 365 days. |


## Fashion create/retry contract (2026-10-13)

- `POST /api/fashion/intake` (`CreateFashionIntakeDto`) and
  `POST /api/fashion/listings` (`CreateFashionDraftDto`) accept optional
  `captureId: UUID`. Reuse it with the same SKU and payload when retrying an
  interrupted create. Only the same organization and original actor receive
  the existing item; another item using that SKU still returns 409. The UUID is
  stored in operational `_captureId`, never as an eBay aspect.
- `POST /api/fashion/intake/sku` retains `{batch, sizeSuffix?}` and its existing
  response. Prefix reservation now coordinates globally across organizations,
  skips any occupied size suffix for a base, and uses bounded database lock waits.
- Intake create returns after durable database persistence. Identification
  submission continues in the background; submission failure/deadline is
  recorded as `_analysisStatus=failed` for retry.
- Existing Fashion access/create permissions and strict DTO validation remain.
  No new endpoints, permissions or schema changes. See
  [Fashion Quick Capture](FASHION_QUICK_CAPTURE.md).

## MotoArk lifecycle (deployed 2026-11-03)
`POST /api/integrations/motoark/order-events` (`motoark.orders.notify`) durably
accepts signed purchase, shipment, cancellation, return, and refund facts with
atomic event deduplication and stock processing. `GET /order-events/:eventId`
and `GET /quantities/:listingId` beneath the same prefix require
`motoark.orders.view`. Physical receipt/restocking additionally require the
corresponding `motoark.returns.receive` / `motoark.returns.restock` permission.
Use the separate `MOTOARK_ORDER_WEBHOOK_SECRET`; HTTP 202 confirms receipt,
while `status` reports applied/pending/rejected. See the
[complete contract, examples, and rollout gate](MOTOARK_ORDER_LIFECYCLE.md).
The deployed release adds stable snapshot `afterId` and committed change
`afterSequence`/`throughSequence` cursors, decimal-string listing revisions,
organization-scoped ordered callbacks, and atomic conflict-aware legacy sale
receipt keys. The older production route descriptions below describe the
runtime before this release; see the
[production record](../operations/MOTOARK_RELEASE_2026-11-02.md).
> Fashion completion candidate (2026-09-09): see docs/architecture/FASHION_WORKSPACE_COMPLETION.md for route/API changes, scoped services, password_change_required migration and seed variable names, test evidence, deployment procedure, and explicitly unimplemented requirements. This candidate is not yet deployed.

> **Source**: Consolidated from `docs/API_MAP.md` (557 lines) and `docs/architecture/api-map.md` — 2026-05-29.
> Complete API endpoint reference. All routes under global prefix `/api` (set in `main.ts`).

---

## Base Configuration

- **Global Prefix**: `/api` (set in `main.ts`)
- **Auth**: JWT Bearer token in `Authorization` header
- **Rate Limiting**: 10/s, 100/min, 1000/hr per endpoint per signed-in user (per IP otherwise); signed-in GETs 30/s, 600/min, 10000/hr via `ThrottlerGuard`
- **Validation**: Global `ValidationPipe` with `forbidNonWhitelisted: true`
- **CORS**: Configured in `main.ts` from `CORS_ORIGIN` env var
- **Swagger**: Available at `/api/docs` (non-production only)

---

## FEBEST pre-enriched import

The protected pipeline upload accepts `importMode=pre_enriched_febest_v1` in addition to `legacy_gridx`. The FEBEST mode requires exact `Manifest`, `Products`, and `Fitments` sheets and is revalidated server-side before a BullMQ job is created.

| Method | Path | Permission | Description |
|--------|------|------------|-------------|
| POST | `/api/pipeline/pre-enriched-febest/dry-run` | `pipeline.run` | Validates the exact workbook schema and returns errors, warnings, counts, and `readyForImport`; performs no DB or eBay writes |
| POST | `/api/pipeline/upload` | `pipeline.run` | Accepts `importMode=pre_enriched_febest_v1`; invalid or non-ready workbooks are rejected before enqueue |

Trusted-mode worker behavior: approved HTML, official image URLs, item specifics, and accepted fitments are persisted as draft catalog/listing rows only after collision preflight. It bypasses legacy generation and the mandatory optimization queue; publication is never performed by this mode.

## Pipeline listing optimization

| Method | Path | Permission | Description |
|--------|------|------------|-------------|
| POST | `/api/pipeline/jobs/:id/optimize-all` | `pipeline.run` | Re-runs listing optimization for all products in the selected marketplace. An explicit Optimize All request forces stale or previously reviewed results through current fitment/title rules; it updates draft catalog/listing data only and does not publish listings or approve compatibility. |

The endpoint accepts optional `marketplace` (`US`, `DE`, or `AU`), `limit`, `aiBudgetListings`, and `listingQualityProfile` values. Background retries remain resumable and do not force already-completed products.

## Authentication

All endpoints require authentication unless marked with `@Public()` decorator.

### Auth Endpoints (Public)

| Method | Path | Description |
|--------|------|-------------|
| POST | `/api/auth/login` | Login with email/password, returns JWT |
| POST | `/api/auth/register` | Register new user |

### Auth Endpoints (Protected)

| Method | Path | Description |
|--------|------|-------------|
| GET | `/api/auth/me` | Current user profile + permissions |
| POST | `/api/auth/logout` | Logout (client-side token discard) |
| PATCH | `/api/auth/change-password` | Change current user password (requires currentPassword + newPassword) |
| GET | `/api/auth/organizations` | List user's organizations |

### Auth Response Format

```json
{
  "accessToken": "eyJhbGciOiJIUzI1NiIs...",
  "user": { "id": "uuid", "email": "user@example.com", "name": "User Name", "role": "staff", "permissions": ["listings.view", "listings.create", ...] }
}
```

---

## Health Check

| Method | Path | Description |
|--------|------|-------------|
| GET | `/api/health` | Liveness/readiness check (@Public) |

---

## Listings

**Base**: `/api/listings` | **Permission**: `listings.*`

| Method | Path | Description | Permission |
|--------|------|-------------|------------|
| GET | `/api/listings` | List all listings | listings.view |
| GET | `/api/listings/:id` | Get listing by ID | listings.view |
| POST | `/api/listings` | Create new listing | listings.create |
| PUT | `/api/listings/:id` | Update listing. A price or quantity change is shared with the SKU's other marketplace versions: the price is converted to each version's currency (AU ×1.55, DE ×0.92, `listings/utils/marketplace-price.ts`) and `catalog_products.price` holds the US-dollar base (since 2026-12-19; before, the number was copied unconverted). | listings.update |
| GET | `/api/listings/:id/unsent-changes` | Live eBay listings of this version's SKU (stores the user can access) that were not sent a later hand edit: a `manual_edit` revision newer than the last publish, and title or price differs from Omni's copy of the listing. Same marketplace as the version only. Calls no eBay API. | listings.view |
| PATCH | `/api/listings/:id/product` | One save for the Catalog detail panel and the product editor (Phase 3 slice 3c, 2026-12-19). Body `{ version, listing?: { title, description, conditionId, categoryId (eBay category number, per marketplace version since slice 4), location, customLabelSku, shippingProfileName, returnProfileName, paymentProfileName }, product?: { brand, mpn, oemPartNumber, partType, placement, material, features, countryOfOrigin, startPrice, quantity } }`. `listing` fields change this marketplace version only; on the US / no-marketplace version (or the only version) title, description and policies also update `catalog_products`. `product` fields reach `catalog_products` and every version of the SKU; `startPrice` is in this version's currency. Brand, part numbers and other `product` specifics also need `catalog.update`. Same guards as PUT (scope, version 409, `listings.revise`, `listings.price_override`, revision, audit log), one transaction. | listings.update |
| DELETE | `/api/listings/:id` | Delete listing | listings.delete |
| POST | `/api/listings/bulk` | `{ ids (≤500), changes, versions?, priceAdjust? }` → `{ updated, failed[] }`. `priceAdjust: { mode: 'markup'\|'markdown', percentage }` (2026-12-19) changes each listing's own price. Like a single `PUT`, a price/quantity change also reaches `catalog_products` and the SKU's marketplace siblings. Changes Omni records only, never live eBay listings | listings.update |
| GET | `/api/listings/:id/history` | Get revision history | listings.view |
| POST | `/api/listings/:id/generate` | AI-generate listing | listings.generate |

### Catalog search status

`GET /api/listings/search`, `/search/facets` and `/listings/export` accept `studioFrom` (included) and `studioTo` (excluded), ISO-8601: units whose studio photos are from those days, by the Image Drive day.

`GET /api/listings/search` accepts comma-separated `catalogStatus` values:
`published`, `ready_to_publish`, `needs_review`, and `need_images`. Search rows
include `catalogStatus` and `publishBlocked`; manual-review and protected
catalog lifecycle holds are reported as `needs_review` and excluded from the
other publish-readiness states. The catalog UI uses this flag to prevent single
and bulk publish attempts, while the durable eBay publish validator rechecks
the hold before sending a marketplace request.

### Catalog search: Intake parameters (Phase 3 slice 3f, 2026-12-19)

`GET /api/listings/search` carries the Inventory workbench's filters and columns, so one list can replace both.
- **Filters:**
  - `origin=add_part|pipeline_import` (`add_part` is the Intake view);
  - `missingPhotos=1` (fewer than 2 photos);
  - `minWeight` / `maxWeight`;
  - `enrichment=` a comma list of `idle,ready,enriching,completed,needs_review,failed`.
- **The facets endpoint** applies the same filters.
- **Sorts** (SKU-grouped path only): `location_*`, `validation_*` (missing-field count), `enrichment_*` (idle < ready < enriching < needs_review < completed < failed, the workbench order), `fitments_*`.
- **`include=intake`** adds `intake` to each item: `{ origin, weight, version, photoCount, missingFields[], enrichmentStatus, failureReason, fitmentCount, pipelineJobStatus }`.
- **One definition:** the rules live in `listings/utils/intake-fields.ts`, shared with the workbench service. The SQL and JS versions agreed on all 92,565 live rows of a prod copy.
- **Speed:** the SKU-grouped path picks the page on narrow rows, then loads full columns and per-row status checks for the page's rows only. The default Auto Parts list took 4.7 s on prod before; the narrow query takes ~0.9 s.
- **Unchanged:** results, totals and order are the same as before (24 request shapes compared on a prod copy). Text search is unchanged too.
- **Whole-SKU fast path (2026-12-20):** when `q` is one token that is exactly an existing SKU, the search, `/search/facets` and `/search/suggest` match that SKU and SKUs starting with it only (index `idx_listing_records_lower_sku`); suggestions then list SKUs only. Any other `q` uses full text plus fuzzy similarity as before. See `docs/decisions.md`, 2026-12-20.

### Listings V2 (Cached)

**Base**: `/api/v2/listings` | `listings.view`

| Method | Path | Description |
|--------|------|-------------|
| GET | `/api/v2/listings` | Cached listing list |

### Export Rules

`ExportRuleController` (was served at `/api/api/export-rules`, no callers) — Removed 2026-12-19 (never used in production; see [docs/audits/2026-12-19-app-coherence-audit.md](../audits/2026-12-19-app-coherence-audit.md)). `ExportRuleService` is kept.

---

## Catalog Import

### Import

**Base**: `/api/catalog-import` | `catalog.*`

| Method | Path | Description | Permission |
|--------|------|-------------|------------|
| POST | `/api/catalog-import/upload` | Upload CSV file | catalog.import |
| GET | `/api/catalog-import/jobs` | List import jobs | catalog.view |
| GET | `/api/catalog-import/jobs/:id` | Get job status | catalog.view |

### Catalog Products

**Base**: `/api/catalog-products` | `catalog.*`

| Method | Path | Description | Permission |
|--------|------|-------------|------------|
| GET | `/api/catalog-products` | List catalog products | catalog.view |
| GET | `/api/catalog-products/:id` | Get product details | catalog.view |
| PATCH | `/api/catalog-products/:id` | Update product. Changed fields are copied to the SKU's listing rows, except that title, description and policy names go only to the US / no-marketplace version (or every version when there is none), and the price is converted per currency (since 2026-12-19). | catalog.update |
| PATCH | `/api/catalog-products/by-sku/:sku` | Update product by SKU. No UI caller since 2026-12-19: eBay Preview used to call it silently on every edit | catalog.update |
| POST | `/api/catalog-products/backfill-categories` | Backfill missing eBay category IDs via Taxonomy API | catalog.update |
| POST | `/api/catalog-products/export-templates` | Export listing templates as ZIP. Optional `storeId` (eBay store whose token hosts the photos on eBay Picture Services; default: first active eBay store the user can access). Products with no usable photo are left out (`X-Excluded-Skus`); 422 if none is left. | catalog.export |

### Compliance

**Base**: `/api/catalog-import/compliance` | `catalog.compliance`

| Method | Path | Description |
|--------|------|-------------|
| POST | `/api/catalog-import/compliance/check` | Run compliance check |
| GET | `/api/catalog-import/compliance/status` | Get compliance status |

---

## Ingestion & Pipeline

### Ingestion

`/api/ingestion/*` (legacy ingestion jobs, `ingestion.*`) — Removed 2026-12-19 (never used in production; see [docs/audits/2026-12-19-app-coherence-audit.md](../audits/2026-12-19-app-coherence-audit.md)).

### Pipeline

**Base**: `/api/pipeline` | `pipeline.*`

| Method | Path | Description | Permission |
|--------|------|-------------|------------|
| POST | `/api/pipeline/run` | Run pipeline job | pipeline.run |
| POST | `/api/pipeline/single-listing/add-part` | Warehouse intake — part type, condition, brand, part #, price, qty → unidentified draft. No MPN-only guessed title; photo identification and optimization wait for at least two photos. | listings.create |
| POST | `/api/pipeline/single-listing/add-part` | Warehouse intake — part type, condition, brand, part #, price, qty → draft listing. Add Part does not assign an MPN-only guessed title; photo identification and optimization wait for at least two photos. Optional Image Drive lookup runs after the draft response and cannot replace photos saved in the meantime. The browser aborts a stalled draft request after 45 seconds and asks the user to check Inventory before retrying. | listings.create |
| POST | `/api/pipeline/single` | Submit single listing to enrichment pipeline | pipeline.run |
| GET | `/api/pipeline/single-listing/lookup-pricing` | OpenRouter cost estimates (incl. 15k parts) | listings.create |
| GET | `/api/pipeline/single-listing/brands` | Brand/make options (catalog + OEM list); `?q=` filter | listings.create |
| POST | `/api/pipeline/single-listing/part-lookup` | With 2+ photos, use vision first and fail closed if evidence is inconclusive or conflicts with the supplied number. Photo-less calls may use exact MPN Browse results and then AI text fallback. | listings.create **or** inventory.enrich |
| POST | `/api/pipeline/single-listing/part-lookup` | Accepts part number, brand, vehicle make, and optional images. With 2+ photos, uses authenticated managed-image input and requires a complete OCR token match for the entered number; another printed identifier selected by the model does not override that verified number. Inconclusive evidence fails closed. Provider/storage errors retain their actual error. Photo-less calls may use exact MPN Browse results and then AI text fallback. | listings.create **or** inventory.enrich |
| GET | `/api/pipeline/jobs` | List pipeline jobs | pipeline.view |
| GET | `/api/pipeline/jobs/:id` | Get job details | pipeline.view |

### Review Queue

`/api/ingestion/review/*` — Removed 2026-12-19 (never used in production; see [docs/audits/2026-12-19-app-coherence-audit.md](../audits/2026-12-19-app-coherence-audit.md)).

---

## Motors Intelligence

`/api/motors-intelligence/*` and its review queue (`motors.*`) — Removed 2026-12-19 (never used in production; see [docs/audits/2026-12-19-app-coherence-audit.md](../audits/2026-12-19-app-coherence-audit.md)).

---

## Fitment

**Base**: `/api/fitment` | `fitment.*`

| Method | Path | Description | Permission |
|--------|------|-------------|------------|
| GET | `/api/fitment/makes` | List vehicle makes | fitment.view |
| GET | `/api/fitment/models` | List models for make | fitment.view |
| GET | `/api/fitment/years` | List years for model | fitment.view |
| GET | `/api/fitment/submodels` | List submodels | fitment.view |
| POST | `/api/fitment/import` | Import fitment data | fitment.manage |
| GET | `/api/fitment/vin/:vin` | Lookup VIN | fitment.view |
| GET | `/api/fitment/ebay-mvl/status` | Active MVL releases per marketplace (US/AU/DE/GB) | fitment.view |
| GET | `/api/fitment/ebay-mvl/releases` | List imported MVL releases | fitment.view |
| POST | `/api/fitment/ebay-mvl/import` | Import MVL workbooks from server directory | fitment.manage |
| POST | `/api/fitment/ebay-mvl/import-file` | Import single MVL workbook by path | fitment.manage |
| POST | `/api/fitment/ebay-mvl/validate-batch` | Validate fitment rows (DB-first) | fitment.view |

---

## Channels

**Base**: `/api/channels` | `channels.*`

| Method | Path | Description | Permission |
|--------|------|-------------|------------|
| GET | `/api/channels` | List channel connections | channels.view |
| POST | `/api/channels` | Create channel connection | channels.connect |
| GET | `/api/channels/:id` | Get channel details | channels.view |
| PUT | `/api/channels/:id` | Update channel | channels.manage |
| DELETE | `/api/channels/:id` | Delete channel | channels.manage |

### Stores

**Base**: `/api/stores` | `stores.*`

| Method | Path | Description | Permission |
|--------|------|-------------|------------|
| GET | `/api/stores` | List stores | stores.view |
| POST | `/api/stores` | Create store | stores.manage |
| GET | `/api/stores/:id` | Get store details | stores.view |
| GET | `/api/stores/:id/profiles` | Get available shipping, return, and payment profiles for a store | stores.view |
| PUT | `/api/stores/:id` | Update store | stores.manage |
| GET | `/api/stores/:storeId/listings/published` | Complete published listing data (title/price/images/specifics/policies) for everything live on this store — mirrors the eBay Inventory/Trading API state, kept current by `PublishedListingsSyncService`. Store-scoped wrapper around `PublishedListingsService.list` (`store-published-listings.controller.ts`) | published_listings.view |
| GET | `/api/stores/:storeId/listings/published/:id` | Complete published listing data for one item on this store (404 if the item belongs to a different store) | published_listings.view |

### eBay Publish

**Base**: `/api/channels/ebay` | `ebay.publish`

| Method | Path | Description |
|--------|------|-------------|
| POST | `/api/channels/ebay/publish` | Publish listing to one or more stores (full PublishDto). No app caller since Phase 3 slice 4 (2026-12-20); KNOWN_ISSUES R34 |
| POST | `/api/channels/ebay/publish-batch` | Batch publish multiple payloads |
| POST | `/api/channels/ebay/publish-by-listings` | Publish by listingIds + storeIds; server enriches |
| PATCH | `/api/channels/ebay/offers/price-quantity` | Update price/qty on live offers; each listing read back with GetItem, offer re-saved if the bulk call missed (R36). Returns `{ results }` or 502 |
| DELETE | `/api/channels/ebay/offers/:offerId` | End listing (withdraw offer) |

### PartsBazar360 (push channel)

**Base**: `/api/channels` (`channels.*`) — publishes listings into partsbazar360.com; see
[integrations/partsbazar360-publish.md](../integrations/partsbazar360-publish.md).

| Method | Path | Description | Permission |
|--------|------|-------------|------------|
| GET | `/api/channels/partsbazar360/status` | `{ configured, apiUrl, stores[] }` — whether `PARTSBAZAR360_API_KEY` is set and which sellers are linked | channels.view |
| POST | `/api/channels/partsbazar360/connect` | Link a seller (`{ storeName, sellerStoreId }`); verified live against `…/listings/health?storeId=` before anything is saved; idempotent per seller | channels.manage |
| POST | `/api/channels/partsbazar360/listings/:listingId/refresh` | Re-check import state on PartsBazar360 and update the channel instance | channels.publish |
| POST | `/api/channels/publish-multi` | `channels: ['partsbazar360']`; optional `storeId` targets one linked seller (otherwise the latest active connection) | channels.publish |
| POST | `/api/channels/bulk-publish` | Same, for many listings; optional `storeId`. Returns `{ total, enqueued, errors[] }` | channels.publish |
| POST | `/api/channels/listings/:listingId/channel/partsbazar360/end` | Takes the offer off sale on PartsBazar360 (calls the receiver) | channels.publish |
| POST | `/api/channels/:connectionId/test` | For this channel: live health check against PartsBazar360 | channels.manage |

`storeId` on `publish-multi`/`bulk-publish` (new, optional) applies to every channel: the job
now publishes to that store rather than the connection's primary store.

---

## Product Verticals

**Base**: `/api/verticals` | protected by RBAC

| Method | Path | Description | Permission |
|--------|------|-------------|------------|
| GET | `/api/verticals/profiles` | List supported vertical profiles and attribute fields | catalog.view |
| GET | `/api/verticals/stores` | List organization eBay stores with vertical configuration | settings.view |
| GET | `/api/verticals/stores/:storeId/config` | Read a store's enabled/default/workflow vertical config | settings.view |
| PATCH | `/api/verticals/stores/:storeId/config` | Update store vertical configuration | settings.manage |
| GET | `/api/verticals/catalog/:productId/category-metadata` | Read marketplace category/aspect/condition metadata | catalog.view |
| POST | `/api/verticals/families` | Create a non-automotive product family | catalog.update |
| GET | `/api/verticals/families/:familyId/variants` | List family variants | catalog.view |
| POST | `/api/verticals/families/:familyId/variants` | Create a family variant | catalog.update |
| POST | `/api/verticals/variant-mappings` | Create or persist a variant marketplace mapping | ebay.publish |
| POST | `/api/verticals/families/:familyId/publish` | Upsert Inventory API items/offers, create an item group, and publish the family | ebay.publish |

The catalog upload endpoint also accepts multipart field `vertical`; omitted or
legacy values resolve to `automotive`. Non-automotive publishing is fail-closed
when `multi_vertical_catalog` is disabled and never receives Motors fitment or
category fallback behavior. For `vertical=fashion`, this same upload flow recognizes the Artistic Server catalogue export headers and keeps source image, measurement, and item-specific provenance on editable Fashion drafts.

## eBay Integrations

**Base**: `/api/integrations/ebay` | `ebay.*`

| Method | Path | Description | Permission |
|--------|------|-------------|------------|
| GET | `/api/integrations/ebay` | List connected accounts | ebay.view |
| POST | `/api/integrations/ebay` | Connect new account | ebay.connect |
| GET | `/api/integrations/ebay/:id` | Get account details | ebay.view |
| DELETE | `/api/integrations/ebay/:id` | Disconnect account | ebay.manage |
| POST | `/api/integrations/ebay/:id/sync` | Sync account data | ebay.sync |
| GET | `/api/integrations/ebay/:id/policies` | Get business policies | ebay.view |
| POST | `/api/integrations/ebay/accounts/:id/reconnect` | Re-authorize this account in place (since 2026-11-12 the callback no longer creates a second connection/store); different-seller logins are rejected. Body optional since 2026-11-18: `marketplaceId`, `environment`, `accountDisplayName`, `internalStoreId` default to the account's own values. SellerPundit accounts are refused (400). | ebay.connect |

### Multi-Store

**Base**: `/api/ebay` | `ebay.*`

---

## Published Listings (live eBay mirror)

**Base**: `/api/published-listings` | `published_listings.*`

| Method | Path | Description | Permission |
|--------|------|-------------|------------|
| GET | `/api/published-listings` | List/filter published listings. `sku` (2026-12-20) = exact stored SKU, every listing of one part (`idx_epl_sku`); pass `storeSlug=all` for every store (the default is Blackline + Salvage only). The Catalog "Published" panel uses `sku&storeSlug=all&status=active`. `site` (2026-12-22) = `us`, `other` or a country code: the listing's own eBay site, not the store's marketplace. | published_listings.view |
| POST | `/api/published-listings/table-edits` | Title, price and quantity changes for 1-200 listings, each with its own values. Body `{ organizationId, edits: [{ listingId, title?, price?, quantity?, shown: { title?, price?, quantity? }, confirmLow? }] }`; `shown` is what the person saw, and a row that differs on eBay is held. Returns `{ batchId, queued, refused: [{ listingId, reason }] }` | published_listings.manage |
| GET | `/api/published-listings/table-edits/batches/:batchId` | `organizationId`. Status, result and current values per listing, and the number still open | published_listings.view |
| GET | `/api/published-listings/table-edits/history` | `organizationId`. Latest 200 table changes of the last 90 days in the person's stores | published_listings.view |
| GET | `/api/published-listings/primemotive` | Paginated JSON feed from the RealTrackApp database, restricted server-side to the authenticated organization's Primemotive store, rows with an eBay item ID and database `listingStatus=active`; no item-specific make filter is applied. `includeCatalogData=true` optionally adds linked RealTrackApp catalog source fields; it does not synthesize canonical Partslink24 values. | published_listings.external_feed |
| GET | `/api/published-listings/primemotive/changes` | Paginated, durable listing change events since required `updatedAfter` (`updateAfter` alias accepted), including added, updated, and removed rows | published_listings.external_feed |
| GET | `/api/published-listings/primemotive/sales-events` | Paginated inbound sale-event log for the authenticated organization | published_listings.view |
| POST | `/api/published-listings/primemotive/webhooks/sales` | Record only `listing.sold` for a Primemotive listing; sequential event-ID duplicate lookup, no atomic concurrent deduplication; does not change listing/inventory quantities | published_listings.sales.notify |
| GET | `/api/published-listings/export` | Export a 10,000-row CSV page; use `page=1`, `page=2`, etc. with the same filters | published_listings.export |
| GET | `/api/published-listings/summary` | Dashboard counts | published_listings.view |
| GET | `/api/published-listings/sync-logs` | Sync job history | published_listings.view |
| GET | `/api/published-listings/stores` | Connected stores with listing counts | published_listings.view |
| GET | `/api/published-listings/sync-status` | Per-store sync health | published_listings.view |
| POST | `/api/published-listings/sync` | Enqueue store sync from eBay | published_listings.sync |
| POST | `/api/published-listings/liveness/reconcile` | Start a background run that marks listings ended on eBay as ended in Omni (listing mirror pass, then Inventory offer pass, then with `trading: true` the Trading-only pass; body `{ organizationId?, skipOffers?, trading? }`). Returns `{ started }`. Also runs daily (`LISTING_LIVENESS_CRON`, default `30 5 * * *`) and the Trading pass daily (`LISTING_LIVENESS_TRADING_CRON`, default `30 8 * * *`); `off` disables either. `GET liveness/last` shows the result, with a `trading` block (`rowsChecked`, `ended`, `unconfirmed`, `calls`, `storesSkipped`, `stopped`). | published_listings.sync |
| GET | `/api/published-listings/liveness/last` | Status and counts of the last liveness run in this process | published_listings.sync |
| GET | `/api/published-listings/trading-enrichment/budget` | Trading API rate-limit budget status | published_listings.view |
| POST | `/api/published-listings/trading-enrichment/batch` | Pre-enrich listings via Trading API (warm cache) | published_listings.sync |
| GET | `/api/published-listings/:id` | Listing detail (+ raw eBay payload); `includeCatalogData=true` optionally adds linked RealTrackApp catalog source fields | published_listings.view |
| GET | `/api/published-listings/:id/trading-enrichment` | Trading API enrichment (images, compatibility, description, item specifics). Returns cached data (<7 days) or fetches from eBay. ~1.7s on cache miss, <10ms on hit. | published_listings.view |
| GET | `/api/published-listings/:id/revisions` | Audit/revision history | published_listings.view |
| PATCH | `/api/published-listings/:id` | Revise title/price/qty/images | published_listings.manage |
| POST | `/api/published-listings/:id/end` | End listing on eBay | published_listings.manage |
| POST | `/api/published-listings/:id/relist` | Relist ended offer | published_listings.manage |
| POST | `/api/published-listings/:id/refresh` | Re-sync single listing | published_listings.sync |
| POST | `/api/published-listings/:id/competitor-pricing` | Refresh competitor pricing for one listing | published_listings.sync |
| POST | `/api/published-listings/bulk` | Bulk price/qty/end/sync | published_listings.bulk |
| GET | `/api/published-listings/bulk/:jobId` | Bulk job status | published_listings.view |

The Primemotive JSON feed reads the RealTrackApp database mirror; it does not
query eBay per request. It requires the authenticated organization's exact
Primemotive store, a non-empty `ebayItemId`, and database `listingStatus=active`.
It does not require or infer a Mercedes-Benz make value; consumers apply their
own product targeting. These store and active/published constraints cannot be
overridden by caller filters. `page` defaults to 1; `limit` defaults to 50 and
is capped at 200. The response includes `items`, `total`, `page`, and `limit`.
It supports `updatedAfter=<ISO-8601 timestamp>`
and the compatibility alias `updateAfter` for incremental polling, returning
matching listing objects updated at or after the database timestamp. External
consumers should upsert by listing `id`; `status=all` cannot broaden this feed
to include inactive rows.

`GET /api/published-listings/primemotive/changes` is the durable incremental
change feed. It requires `updatedAfter` (or `updateAfter`), uses an inclusive
timestamp, and returns `listing.added`, `listing.updated`, and `listing.removed`
events in ascending order. A removal event contains the last listing snapshot,
including `listingStatus: "removed"` for a physical row deletion. Page through
the complete `total` before advancing the timestamp watermark; event IDs are
stable for deduplication. A database trigger writes these events in the same
transaction as the listing change, including full-sync rows marked ended.

When `PRIMEMOTIVE_LISTING_WEBHOOK_URL` and
`PRIMEMOTIVE_LISTING_WEBHOOK_SECRET` are configured, the backend also pushes
the same events to the receiver. Delivery is signed over the exact
`<timestamp>.<raw JSON body>` bytes with HMAC-SHA256 in `X-Primemotive-Timestamp` and
`X-Primemotive-Signature: sha256=<hex>`. Failed deliveries retry with backoff;
the receiver should deduplicate by `eventId`.

The list endpoints and `GET /api/published-listings/:id` accept
`includeCatalogData=true` to add a `catalogData` object from the linked
`catalog_products` record. It includes stored identifiers, descriptive fields,
attributes, source category, and explicitly MVL-validated fitment rows when
available. Review-only, rejected, and untagged fitment rows are excluded. Only
records owned by the listing's organization or legacy records with no
organization ID are included; other-organization links return
`catalogData: null`. These are RealTrackApp source values, not certified
Partslink24 keys or a normalized Partslink24 catalog export.

`GET /api/published-listings/sync-status` reports the latest completed
non-single sync record per store together with the connection state. A completed
sync newer than an older failed attempt clears the failed health flag. The
staleness window is controlled by `PUBLISHED_LISTINGS_SYNC_STALE_AFTER_HOURS`;
production uses 192 hours for its weekly scheduled full mirror refresh.

The sale webhook body requires `eventType: "listing.sold"`, an external `eventId`,
the feed's `listingId`, `soldAt`, and positive `quantity`. `externalOrderId`, `unitPrice`,
and `currency` are optional. The sender authenticates with a bearer JWT and the
`published_listings.sales.notify` permission, and signs the raw request body with
`PRIMEMOTIVE_SALES_WEBHOOK_SECRET` using the timestamped HMAC scheme in the integration
guide. The server verifies the listing belongs to the authenticated organization and
Primemotive store, records the event, and returns `accepted` or `duplicate`. It does not
change listing quantity or inventory.

**2026-11-02 source assessment:** Cancellation, return, and refund event types
are rejected by the sale DTO. Duplicate detection is a lookup followed by an
insert, without a database-enforced logical event key or payload comparison.
The standard Compose backend omits `PRIMEMOTIVE_SALES_WEBHOOK_SECRET`
forwarding. See the [MotoArk gap analysis](../integrations/motoark-order-lifecycle-gap-analysis.md)
for the proposed dedicated lifecycle contract and stock/channel integration;
those proposed endpoints are not implemented.

CSV export uses the same filters as the list endpoint and returns up to 10,000
rows per file. `page` defaults to `1`; `page=2` returns rows 10,001–20,000 of
the same ordered query. The response filename includes the requested page.

### Trading API Enrichment (PartsBazar360 integration)

Fetches full eBay Trading API data for a listing — all gallery images, complete
vehicle compatibility (130+ rows), styled HTML description, and item specifics
(MPN, OE/OEM). Cached in DB for 7 days. Rate-limited to ~4,500 calls/day.

**`GET /api/published-listings/:id/trading-enrichment`**

Query params: `force` (`true` to bypass cache)

```json
{
  "data": {
    "enrichedAt": "2026-07-29T03:30:00.000Z",
    "source": "trading_api",
    "imageUrls": ["https://i.ebayimg.com/..."],
    "compatibility": { "compatibleProducts": [{"compatibilityProperties": [{"name":"Year","value":"2020"},{"name":"Make","value":"Cadillac"},...]}] },
    "description": "<style>...</style><div>...</div>",
    "itemSpecifics": { "Brand": ["Cadillac"], "Manufacturer Part Number": ["9597375"] }
  },
  "cached": true,
  "budget": { "used": 42, "remaining": 4458, "limit": 4500, "resetDate": "2026-07-29" }
}
```

**`POST /api/published-listings/trading-enrichment/batch`**

Body: `{ "listingIds": ["uuid-1", "uuid-2"], "force": false }`
Response: `{ "enriched": 2, "skipped": 0, "failed": 0 }`

**`GET /api/published-listings/trading-enrichment/budget`**

Response: `{ "used": 42, "remaining": 4458, "limit": 4500, "resetDate": "2026-07-29" }`

Full integration guide: `docs/integrations/partsbazar360-trading-enrichment.md`

| Method | Path | Description | Permission |
|--------|------|-------------|------------|
| GET | `/api/ebay/stores` | List eBay stores | ebay.view |
| POST | `/api/ebay/stores` | Create store | ebay.manage |
| GET | `/api/ebay/stores/:id` | Get store details | ebay.view |
| PUT | `/api/ebay/stores/:id` | Update store | ebay.manage |
| DELETE | `/api/ebay/stores/:id` | Delete store | ebay.manage |

### OAuth Callback (Public)

| Method | Path | Description |
|--------|------|-------------|
| GET | `/api/integrations/ebay/callback` | eBay OAuth callback (@Public) |

### SellerPundit

**Base**: `/api/integrations/ebay/sellerpundit`

| Method | Path | Description |
|--------|------|-------------|
| POST | `/api/integrations/ebay/sellerpundit/login` | Login to SellerPundit |
| GET | `/api/integrations/ebay/sellerpundit/stores` | List imported stores |
| POST | `/api/integrations/ebay/sellerpundit/sync` | Sync stores/tokens/policies |
| GET | `/api/integrations/ebay/sellerpundit/config` | Get org-level config |
| PUT | `/api/integrations/ebay/sellerpundit/config` | Update org-level config |

---

## Inventory

**Base**: `/api/inventory` | `inventory.*`

> **Retired 2026-12-19 (Phase 3 slice 3f-3):** these routes now answer 404. Catalog's Intake view lists and filters these rows through `GET /api/listings/search` (`origin=add_part&include=intake`), and deletes go through `/api/listings`.
> - `GET /api/inventory/listings` (now 400: the path falls through to `GET :listingId`) and `GET /api/inventory/listings/facets`;
> - `GET /api/inventory/filters/{brands,makes,models,categories}`;
> - `DELETE /api/inventory/listings/:listingId` and `POST /api/inventory/listings/bulk-delete`;
> - `GET/PUT /api/inventory/:id/editor` and `POST /api/inventory/:id/publish` (`InventoryEditorController`, `InventoryEditorService`, `InventoryPublishService`).
>
> **Traffic on prod over the 14 days before removal:** list 93 calls and facets 94, all from the old Workbench page and none after the Intake view went live. Every other route here: 0. Per-listing routes keep the organization/vertical/store scope from slice 3a.

| Method | Path | Description | Permission |
|--------|------|-------------|------------|
| GET | `/api/inventory/listings/:listingId/detail` | Full part detail for modal (fitments, US/AU/DE variants, pipeline job, enrichmentStage, failureReason, failureClass) | inventory.view |
| GET | `/api/inventory/listings/:listingId/enrichment-status` | Poll enrichment progress — returns `{ status, stage }`; a photo identity mismatch with 2+ saved images reports `needs_review`. | inventory.view |
| PATCH | `/api/inventory/listings/:listingId/images` | Attach uploaded photo URLs to a draft listing; at least two photos queue enrichment (unless `autoEnrich: false`, which the Catalog detail panel sends), and new photos can rerun completed enrichment. Since 2026-12-19 the photo list is also written to `catalog_products.imageUrls` and every other version of the SKU. | listings.update |
| PATCH | `/api/inventory/listings/:listingId/images/reorder` | Reorder or remove the complete image URL array for an automotive listing; the first image is primary | listings.update |
| POST | `/api/inventory/part-lookup` | Fetch details for one listing; Add Part requires 2+ photos, reads private S3 images into bounded vision inputs, ignores stale `cType` prompt hints, requires the supplied MPN in visible label text plus complete label/overall coverage, fails closed when evidence is inconclusive, and syncs successful photo identity fields and normalized title to its CatalogProduct | inventory.enrich |
| POST | `/api/inventory/part-lookup/bulk` | Vision-first fetch details for multiple listings | inventory.enrich |
| POST | `/api/inventory/inline-enrich` | **Complete inline enrichment:** photo-first identity lookup, validation-gated EnrichmentPipeline, and AI content generation. Photo-derived identity is preserved; failed validation leaves the draft for review. | inventory.enrich |
| PATCH | `/api/inventory/listings/:listingId/images` | Append uploaded photo URLs; at least two photos queue enrichment unless `autoEnrich: false`, and newly added photos can rerun a previously completed enrichment. The list also reaches the product master and the SKU's other versions (2026-12-19); so does `images/reorder`. | listings.update |
| PATCH | `/api/inventory/listings/:listingId/images/reorder` | Replace the complete image URL array for an automotive listing; the first image is primary | listings.update |
| POST | `/api/inventory/part-lookup` | Fetch details for one listing: Add Part records require 2+ photos; photo-based lookups fail closed when visual evidence is inconclusive or conflicts with the supplied number | inventory.enrich |
| POST | `/api/inventory/part-lookup/bulk` | Fetch details for multiple listings using photo-first lookup and exact-MPN/vehicle-make checks | inventory.enrich |
| POST | `/api/inventory/inline-enrich` | Enqueue photo-first inline enrichment when at least two photos are present. New image evidence can rerun a completed job. Failed validation preserves photo-derived identity and leaves the draft for review. | inventory.enrich |
| POST | `/api/inventory/send-to-catalog` | **Send to catalog:** Create or update `CatalogProduct` records from enriched listing data (title, brand, price, images, fitments) | inventory.enrich |
| GET | `/api/inventory/:listingId` | Get inventory ledger for a listing | inventory.view |
| POST | `/api/inventory/:listingId/adjust` | Adjust quantity | inventory.adjust |
| POST | `/api/inventory/:listingId/allocations` | Per-store allocation | inventory.allocate |
| POST | `/api/inventory/reconcile` | Reconcile inventory | inventory.reconcile |

---

## Orders

**Base**: `/api/orders` | `orders.*`

| Method | Path | Description | Permission |
|--------|------|-------------|------------|
| GET | `/api/orders` | List orders | orders.view |
| GET | `/api/orders/:id` | Get order details | orders.view |
| PUT | `/api/orders/:id` | Update order | orders.update |
| POST | `/api/orders/:id/ship` | Mark as shipped | orders.ship |
| POST | `/api/orders/:id/refund` | Process refund | orders.refund |
| POST | `/api/orders/import` | Import orders | orders.import |

**Store scope (2026-12-19):** `GET /api/orders`, `/api/orders/stats` and `/api/orders/:id`
return only orders of the caller's stores when the user does not have "all stores"
(`users.store_access_all = false`): `store_id` must be one of their
`user_store_assignments`. Orders with no store are hidden from such users, and an order
outside their stores answers 404. Users with all stores see every order, as before. The
order write routes are not store-scoped yet (see KNOWN_ISSUES).

---

## Dashboard & Audit

**Base**: `/api/dashboard` | `dashboard.*`

| Method | Path | Description | Permission |
|--------|------|-------------|------------|
| GET | `/api/dashboard` | Get dashboard KPIs | dashboard.view |
| GET | `/api/dashboard/sales` | Get sales data | dashboard.view |
| GET | `/api/dashboard/inventory` | Get inventory summary | dashboard.view |

### Audit Logs

**Base**: `/api/audit-logs` | `audit.*`

| Method | Path | Description | Permission |
|--------|------|-------------|------------|
| GET | `/api/audit-logs` | List audit logs | audit.view |
| GET | `/api/audit-logs/:entity/:id` | Get entity audit trail | audit.view |


**Store scope (2026-12-19):** for users without "all stores", `GET /api/dashboard/summary`,
`/api/dashboard/sales` and `/api/dashboard/kpis` count only sales of their assigned stores,
and listing counts cover listings in those stores plus catalog listings in no store; these
answers are not cached. Passing a `storeId` outside their stores gives 403. The other
dashboard routes (`activity`, `channel-health`, `inventory-alerts`, `multi-store`) are not
store-scoped yet.

---

## Settings

**Base**: `/api/settings` | `settings.*`

| Method | Path | Description | Permission |
|--------|------|-------------|------------|
| GET | `/api/settings` | Get settings | settings.view |
| PUT | `/api/settings` | Update settings | settings.manage |
| GET | `/api/settings/pricing-rules` | Get pricing rules | pricing.view |
| POST | `/api/settings/pricing-rules` | Create pricing rule | pricing.manage |

---

## Client Settings (White-Label)

**Base**: `/api/client-settings` | `client_settings.*` (super_admin only)

| Method | Path | Description |
|--------|------|-------------|
| GET | `/api/client-settings` | Get client settings |
| PATCH | `/api/client-settings` | Update settings |
| GET | `/api/client-settings/branding/public` | Get public branding (@Public) |

---

## RBAC Admin

**Base**: `/api/rbac` | `users.*`, `roles.*`

### Users

| Method | Path | Description | Permission |
|--------|------|-------------|------------|
| GET | `/api/rbac/users` | List users | users.view |
| POST | `/api/rbac/users` | Create user | users.create |
| PATCH | `/api/rbac/users/:id/role` | Assign primary role | roles.assign |
| PATCH | `/api/rbac/users/:id/deactivate` | Deactivate user | users.deactivate |
| PATCH | `/api/rbac/users/:id/reset-password` | Admin reset user password | users.reset_password |

### Roles

| Method | Path | Description | Permission |
|--------|------|-------------|------------|
| GET | `/api/rbac/roles` | List roles | roles.view |
| POST | `/api/rbac/roles` | Create role | roles.manage |
| PUT | `/api/rbac/roles/:id` | Update role | roles.manage |
| DELETE | `/api/rbac/roles/:id` | Delete role | roles.manage |
| POST | `/api/rbac/roles/:id/permissions` | Assign permissions | roles.assign_permissions |
| POST | `/api/rbac/users/:id/roles` | Assign roles to user | roles.assign |

---

## Other Modules

### Durable eBay bulk publishing

| Method | Path | Purpose | Permission |
|--------|------|---------|------------|
| POST | `/api/ebay/listings/publish-bulk` | Enqueue 1–500 listing IDs against 1–10 stores as one durable job; every store must belong to the `organizationId` sent (the Auto Parts catalog dialog lists stores from all the user's workspaces and sends one request per owning workspace, then polls each job's targets with the same ID); enforces the 5,000 target/day organization quota and checks the shared eBay Trading API allowance before creating the job | `ebay.publish` |
| POST | `/api/ebay/listings/check` | Phase 3 slice 4 (2026-12-20). Body `{ organizationId?, listingId, storeIds (1–10), requested*PolicyName? }`. For each store runs the publish worker's validation and a read-only listing build, and returns `{ results: [{ storeId, marketplaceId, status: ready \| warnings \| blocked, errors, warnings, listing: { listingRecordId, title, price, currency, quantity, categoryId }, policies: { shipping, return, payment } \| null }] }` (`policies` = names of the policies the listing would carry, added 2026-12-20; a null name = not in the local policy cache, resolved on eBay at publish). Nothing is sent to eBay. Used by the Publish dialog's "Check before publishing" | `ebay.publish` |
| GET | `/api/ebay/listing-jobs/:id` | Read durable publish-job status | `ebay.view` |
| GET | `/api/ebay/listing-jobs/:id/targets` | Read per-listing/per-store progress and results | `ebay.view` |
| POST | `/api/ebay/listings/publish-bulk` | Enqueue 1–500 listing IDs against 1–10 stores as one durable job; accepts an optional `organizationId` validated against the caller's workspace membership, and enforces the 5,000 target/day organization quota. Optional `requestedFulfillmentPolicyName`, `requestedPaymentPolicyName`, and `requestedReturnPolicyName` apply shared profile names to every target and are resolved against each store's own synced policy IDs. Optional `storePolicies` (`storeId`, `marketplaceId?`, per-store names) override them per store. Until 2026-12-20 (slice 4) the Auto Parts controller dropped all of these. Auto Parts targets publish each store's own marketplace version of the SKU (US / AU / DE) when one exists, otherwise the selected row with its price converted (D6). | `ebay.publish` |
| GET | `/api/ebay/listing-jobs/:id` | Read durable publish-job status; accepts optional `organizationId` to scope lookup to a workspace | `ebay.view` |
| GET | `/api/ebay/listing-jobs/:id/targets` | Read per-listing/per-store progress and results; clients must pass the same `organizationId` used when creating the job if the active workspace differs from the user's default | `ebay.view` |

Bulk jobs persist in `ebay_listing_jobs` / `ebay_listing_job_targets` and run
through the `ebay-listing-publish` BullMQ queue at bounded concurrency. The
submission request is idempotent when `idempotencyKey` is supplied.
The catalog client carries the same `organizationId` on the target-poll request
so progress is resolved in the workspace where the job was created.
For native OAuth stores, single and bulk submission check eBay Developer Analytics
(since 2026-12-16) in two pools. Targets that create a new listing (Trading
`AddItem`), plus already pending/processing non-fashion targets, must fit in the
`AddItem` pool (100,000/day). Targets that revise an existing Trading-only listing
(listing ID, no Inventory offer) must leave 100 calls in the shared Trading pool
(5,000/day, reported under `AddFixedPriceItem`), which reads, revisions and the
cross-store sale sync also use. Low capacity
returns a 400 with eBay's reset timestamp; unavailable Analytics returns a 503.
Neither case persists targets or sends requests to eBay.

### Automation

`/api/automation-rules` (`automation.*`) — Removed 2026-12-19 (never used in production; see [docs/audits/2026-12-19-app-coherence-audit.md](../audits/2026-12-19-app-coherence-audit.md)).

### Templates

`/api/templates` (listing templates, `templates.*`) — Removed 2026-12-19 (never used in production; see [docs/audits/2026-12-19-app-coherence-audit.md](../audits/2026-12-19-app-coherence-audit.md)). `/api/listings/generate*` no longer accepts `templateId`.

### Notifications

**Base**: `/api/notifications` | `notifications.*`

GET list, GET `/unread-count` (drives the Auto Parts header bell badge), PATCH `/:id/read`, POST `/mark-all-read`, DELETE `/:id`. WebSocket on `notifications` namespace.

### Storage

**Base**: `/api/storage` | `storage.*`

GET list, POST `/upload`, GET `/:id`, GET `/:id/download`, DELETE `/:id`.
The public `GET /api/storage/serve/{s3Key}` image proxy prefers a sibling
`.webp` object for original JPEG/PNG/GIF/BMP/HEIC/AVIF keys and responds with
a temporary redirect to the original key when the WebP object is absent.
Responsive `_thumb.webp`, `_sm.webp`, `_medium.webp`, and `_lg.webp`
requests retain their existing on-demand self-healing behavior.
The public `GET /api/storage/napa-image/{imageId}?preset={preset}` proxy serves
NAPA Genuine Parts images from the fixed `media.napaonline.com` host. `imageId`
must be numeric; `preset` is limited to `webproof`, `webprooflarge`, or
`webproofxlarge` (default `webprooflarge`). Nginx caches successful responses
for 30 days.

| Method | Path | Description | Access |
|--------|------|-------------|--------|
| GET | `/api/storage/napa-image/:imageId` | Proxy an official NAPA image by numeric ID; optional `preset` is allowlisted | Public |

### Image Drive

**Base**: `/api/image-drive` | `image_drive.*`

| Method | Path | Description | Permission |
|--------|------|-------------|------------|
| GET | `/api/image-drive/folders` | List all folders (with thumbnail URLs, file counts) | image_drive.view |
| POST | `/api/image-drive/folders` | Create folder (name, optional linkedPartNumber) | image_drive.manage |
| PATCH | `/api/image-drive/folders/:id` | Update folder name or linked part number | image_drive.manage |
| DELETE | `/api/image-drive/folders/:id` | Delete folder + all S3 files | image_drive.manage |
| GET | `/api/image-drive/folders/:id/files` | List files in folder (paginated) | image_drive.view |
| POST | `/api/image-drive/folders/:id/upload` | Upload files to folder (multipart, up to 50) | image_drive.upload |
| POST | `/api/image-drive/upload` | Upload with auto-create folder (folderId="auto") | image_drive.upload |
| POST | `/api/image-drive/upload-folder` | Upload up to 50 images from a folder-tree chunk; `filePaths` preserves relative paths and part-number directories are mapped to linked Image Drive folders | image_drive.upload |
| DELETE | `/api/image-drive/files/:id` | Delete single file (+ S3 cleanup) | image_drive.manage |
| GET | `/api/image-drive/files/:id` | Get single file details | image_drive.view |
| POST | `/api/image-drive/files/bulk-delete` | Bulk delete files by IDs | image_drive.manage |
| GET | `/api/image-drive/lookup/:partNumber` | Auto-attach lookup by part number | image_drive.view |
| POST | `/api/image-drive/lookup` | Batch lookup by part numbers | image_drive.view |
| GET | `/api/image-drive/search` | Search folders by name or linked part number | image_drive.view |
| GET | `/api/image-drive/stats` | Get stats (totalFolders, totalFiles, totalSizeBytes) | image_drive.view |
| GET | `/api/image-drive/google-sync` | Google Drive sync: set-up state, last run, totals ([rules](IMAGE_DRIVE_GOOGLE_SYNC.md)) | image_drive.view |
| POST | `/api/image-drive/google-sync/run` | Start a sync run now; `{ started: false }` if one is running or the sync is off | image_drive.upload |
| GET | `/api/image-drive/google-sync/summary` | `from`, `to` (ISO, `to` excluded), `tz`: photos uploaded in that time (to Google Drive, or by hand), by day and shift, with the folder ids and catalogue / waiting-for-sheet counts ([rules](IMAGE_DRIVE_GOOGLE_SYNC.md#sync-date-filter-and-summary)) |
| GET | `/api/photo-listings/summary`, `/items`, `/failed` | Listings made from photo folders ([rules](PHOTO_LISTINGS.md)) | image_drive.view |
| GET | `/api/photo-listings/pipeline-sheet?q=&from=&to=` | The prefilled pipeline sheet (xlsx) of one or two dates: `from` and `to` are required, at most two days apart, else 400 | image_drive.view |
| POST / GET | `/api/photo-listings/pipeline-sheet/prepare`, `/pipeline-sheet/progress` | Read the photos of these dates; how many folders wait, minutes, cost. Same `from`/`to` rule | image_drive.view |
| GET | `/api/ebay/quota` | Calls left today for Browse, Taxonomy, Trading and AddItem, as eBay counts them (kept 60 s) | ebay.view |
| POST | `/api/photo-listings/queue-existing`, `/failed/retry`, `/items/:id/resolve` | Queue older folders, retry, decide an item under review | listings.create |
| POST | `/api/photo-listings/worker/*` | The PC worker's queue; `Authorization: Bearer <PHOTO_LISTINGS_WORKER_TOKEN>`, no JWT | worker key |
| POST | `/api/partsbazar/orders`, `/api/partsbazar/orders/:orderId/cancel` | Orders from partsbazar360.com ([contract](../integrations/partsbazar360-orders.md)); `x-api-key`, no JWT | orders key |
| GET | `/api/partsbazar/orders/:orderId` | Status and tracking of one such order | orders key |
| GET | `/api/stock/pim-link` | Which warehouse items match a PIM product, and how the counts differ | stock.view |
| POST | `/api/stock/pim-link` | Link them; body `{ dryRun?: boolean }`, default `true` | stock.view + stock.warehouses.manage |

`POST /api/image-drive/upload-folder` accepts multipart `files`, a JSON
`filePaths` array aligned with those files, and `topLevelFolderName`. The
frontend chunks larger folder trees into requests of 50 files or fewer. The
response reports `uploaded`, retry-safe `skipped`, `unassigned`, and per-folder
counts.

### Feature Flags

**Base**: `/api/feature-flags` | `feature_flags.*`

CRUD at `/api/feature-flags` (was double-prefixed at `/api/api/feature-flags` until 2026-12-19). Manage restricted to `feature_flags.manage` (super_admin only).

---

## Known Issues

### Double `/api` Prefix

Resolved 2026-12-19: `feature-flag.controller.ts` now declares `feature-flags` (served at `/api/feature-flags`); `export-rule.controller.ts` (was `/api/api/export-rules`, no callers) was deleted.

---

## Frontend API Clients

Located in `src/lib/`:

| Client | File | Base Path |
|--------|------|-----------|
| Auth | `authApi.ts` | `/api/auth` |
| Listings | `listingsApi.ts` | `/api/listings` |
| Catalog | `catalogImportApi.ts` | `/api/catalog-import` |
| eBay | `ebayIntegrationsApi.ts` | `/api/integrations/ebay` |
| Multi-Store | `multiStoreApi.ts` | `/api/ebay` |
| Orders | `ordersApi.ts` | `/api/orders` |
| Inventory | `inventoryApi.ts` | `/api/inventory` |
| Fitment | `fitmentApi.ts` | `/api/fitment` |
| Channels | `channelsApi.ts` | `/api/channels` |
| Settings | `settingsApi.ts` | `/api/settings` |
| RBAC | `rbacApi.ts` | `/api/rbac` |
| Image Drive | `imageDriveApi.ts` | `/api/image-drive` |
| Pipeline | `pipelineApi.ts` | `/api/pipeline` |

---

*Consolidated & reorganized: 2026-06-06. Updated: 2026-08-19.*

## Fashion workspace API

All Fashion routes remain under the normal /api prefix and require JWT plus the listed Fashion permission.

| Method | Path | Permission | Purpose |
|--------|------|------------|---------|
| POST | /api/auth/login with vertical=fashion | fashion.access | Fashion-specific login authorization |
| GET | /api/fashion/workspace | fashion.dashboard.view | Fashion metrics and enabled stores |
| GET | /api/fashion/listings | fashion.listings.view | Organization-scoped Fashion catalog |
| POST/PATCH | /api/fashion/listings and /api/fashion/listings/:id | fashion.listings.create/update | Create or edit a Fashion draft |
| POST | /api/fashion/listings/photos | fashion.listings.create | Multipart Fashion garment photo upload; every accepted JPEG/PNG/WebP source is normalized and stored as WebP, then returns CDN URLs |
| POST | /api/fashion/listings/analyze-images | fashion.listings.create | Analyze a complete photo set; `confirmedKeys` and saved `_confirmedKeys` are not overwritten; photos are kept if analysis fails |
| POST | /api/fashion/listings/generate-content | fashion.listings.create | Build Fashion title/description from confirmed attributes and reported defects |
| POST | /api/fashion/listings/:id/review | fashion.review | Approve or reject authenticity review |
| GET | /api/fashion/listings/:id/review | fashion.authenticity.review | Read private review metadata |
| POST | /api/fashion/listings/:id/quarantine | fashion.incidents.manage | Local quarantine; remote takedown is reported unavailable unless an integration supports it |
| GET/PATCH | /api/fashion/stores and /api/fashion/stores/:storeId/config | fashion.stores.view/settings.manage | View and configure Fashion store enablement |
| POST | /api/fashion/ebay/oauth/start | fashion.stores.manage | Start a vertical-tagged eBay OAuth flow. Connects a new dedicated seller store; since 2026-11-18 a seller already in the workspace (matched by eBay user ID/username or cached business-policy IDs) is re-authorized in place instead |
| POST | /api/fashion/ebay/accounts/:id/reconnect | fashion.stores.manage (store admin access) | Re-authorize an existing Fashion connection in place: same account, store, listing mirrors and policies. The callback rejects an eBay login that is not the same seller (checked by seller ID, or by cached business-policy IDs when the stored ID is a placeholder) and returns to `/fashion/stores?error=conflict&message=…`. SellerPundit connections are refused. |
| POST | /api/fashion/ebay/listings/validate or /publish | fashion.publish | Validate or enqueue an approved Fashion listing against Fashion-enabled seller targets. Validation verifies the exact enabled merchant location for each target marketplace. |
| POST | /api/fashion/ebay/listings/publish-bulk | fashion.access + fashion.publish | From Catalog, publish selected approved items to chosen Fashion stores. Optional `storePolicies` supplies each store's enabled `marketplaceId` and shipping, payment and return policy names. Omitting `marketplaceId` uses the store default. |
| GET | /api/fashion/users | fashion.users.manage | List Fashion workspace members |
| PATCH | /api/fashion/users/:userId/role | fashion.roles.manage | Assign a Fashion role |
| GET | /api/fashion/measurement-templates | fashion.access | Measurement chart templates (points A–E, attribute keys, schematic `diagramSvg`) |
| GET | /api/fashion/warehouses?includeInactive= | fashion.listings.view | Organization warehouses for quick capture |
| POST / PATCH | /api/fashion/warehouses, /api/fashion/warehouses/:warehouseId | fashion.settings.manage | Create (code upper-cased, unique per org) or rename/activate/deactivate a warehouse |
| GET | /api/fashion/intake/batches | fashion.listings.create | Batches with last SKU number and item count |
| POST | /api/fashion/intake/sku | fashion.listings.create | `{ batch, sizeSuffix? }` → next free `<BATCH>-<0001>[-<SIZE>]`; atomic per-org counter seeded from existing SKUs |
| POST | /api/fashion/intake | fashion.listings.create | Quick capture: front/back/tag (required) + additional/size-chart photo URLs, batch, warehouse, condition, department, measurement chart; stages an item titled `Pending identification — <SKU>` and queues identification unless `identify:false`; it does not choose a store or expose the item in Catalog |
| GET | /api/fashion/intake?batch=&status=&q=&source=capture\|all&page=&pageSize= | fashion.listings.view | Paginated intake history (images, warehouse, `_analysisStatus`, review status, catalog handoff status) |
| POST | /api/fashion/intake/:id/add-to-catalog | fashion.listings.create | Add a processed capture item that is not quarantined or flagged for manual review to Catalog and record the acting user/time |
| GET | /api/fashion/reports/activity | fashion.listings.view | Filtered Fashion activity report with counts, uploaded/added actors, item attributes, review status and per-store publication targets |
| GET | /api/fashion/reports/activity/export | fashion.listings.view | CSV export for the activity report using the same filters (up to 250,000 rows per export) |
| POST | /api/fashion/listings/:id/identify | fashion.listings.update | 202; re-queue background identification (draft/needs_review/rejected only) |
| POST | /api/fashion/listings/size-chart | fashion.listings.create | `{ template, unit, values, brandName?, sku? }` → stored branded size-chart WebP URL; 400 on unknown keys or non-numeric values |
| POST | /api/fashion/listings/photos/banner | fashion.listings.create | `{ imageUrl, text, position, theme }` → new WebP copy with a text banner; only this org's Fashion storage keys (403 otherwise) |

`POST /api/fashion/listings/photos` also accepts `?sku=` to name stored files `<SKU>-<timestamp>-<id>.webp`. See docs/architecture/FASHION_QUICK_CAPTURE.md.

Catalog import upload/start accepts Fashion only when the caller has fashion.import; non-Fashion imports still require catalog.import. Vertical is selected server-side from the request and persisted on the import.

Fashion imports of the Artistic Server catalogue export map `Item Specifics` and JSON `Measurements` into the existing Fashion attributes. Unrecognized item specifics remain editable name/value pairs and are included in Fashion publish aspects. Source export measurements remain notes until an operator confirms their unit; unresolved unit confirmation and incomplete image mirroring are both rejected by Fashion publish validation. Source export image URLs are converted to WebP in application S3. No new endpoint or request permission is introduced.

## Business & Industrial workspace API (2026-09-09)

All B&I routes are organization-scoped, require JWT, and use the dedicated
`business_industrial.*` permission namespace. The local workspace is separate
from automotive and Fashion; eBay seller accounts are tagged with an owning
vertical during OAuth.

| Method | Path | Permission | Purpose |
|--------|------|------------|---------|
| GET | `/api/business-industrial/workspace` | business_industrial.dashboard.view | Metrics, category families, and authorized stores |
| GET | `/api/business-industrial/categories` | business_industrial.listings.view | Deliberate category-family choices |
| GET/POST/PATCH | `/api/business-industrial/listings[/:id]` | business_industrial.listings.view/create/update | Create and edit explicit B&I drafts |
| GET/POST | `/api/business-industrial/review[/listings/:id/review]` | business_industrial.review / review.private | Review queue and private evidence record |
| POST | `/api/business-industrial/listings/:id/quarantine` | business_industrial.incidents.manage | Immediate local quarantine plus verified eBay offer withdrawal where a tracked offer exists |
| POST | `/api/business-industrial/units/:unitId/allocate` or `/sold` | business_industrial.listings.update | Atomically allocate a serialized unit to an authorized B&I store, then mark it sold once |
| POST | `/api/business-industrial/webhooks/ebay-enforcement` | signed public webhook (`EBAY_WEBHOOK_SECRET`) | Verify an eBay enforcement signal, quarantine local state, and attempt verified remote withdrawal |
| GET/POST/POST | `/api/business-industrial/incidents`, `/incidents/:id/takedown`, `/incidents/:id/release` | business_industrial.incidents.view/manage/release | Verified incident intake, retryable takedown, release, and audit state |
| GET | `/api/business-industrial/stores` | business_industrial.stores.view | List dedicated B&I seller stores |
| POST | `/api/business-industrial/ebay/oauth/start` | business_industrial.stores.manage | Start vertical-tagged eBay OAuth (a seller already in the workspace is re-authorized in place, no new store; since 2026-11-18) |
| GET | `/api/integrations/ebay/oauth/callback` | Public; uses vertical saved in OAuth state | Complete eBay OAuth and return B&I connections to `/business-industrial/stores` |
| GET | `/api/business-industrial/ebay/accounts` and `/accounts/:id/policies` | business_industrial.stores.view | List dedicated seller accounts and read stored marketplace policies |
| POST | `/api/business-industrial/ebay/accounts/:id/policies/sync` | business_industrial.stores.manage | Synchronize payment, return, and fulfillment policies |
| GET | `/api/business-industrial/ebay/accounts/:id/categories` and `/categories/:categoryId/metadata` | business_industrial.listings.view | Search category leaves and retrieve required aspects/policies |
| POST | `/api/business-industrial/ebay/listings/validate`, `/publish`, `/publish-bulk` | business_industrial.publish | Validate or enqueue approved listings against B&I stores; bulk publish accepts optional shared fulfillment/payment/return profile names and retains them per target for worker-time store-specific resolution |
| GET | `/api/business-industrial/ebay/listing-jobs/:id` and `/listings` | business_industrial.listings.view | Inspect publish jobs and organization-scoped publication channels |
| POST | `/api/business-industrial/ebay/listings/:id/end` | business_industrial.publish | End a B&I publication and verify the remote offer is unpublished |
| GET/POST/PATCH | `/api/business-industrial/users`, `/users/:userId/role`, `/users/:userId/deactivate`, `/users/:userId/stores` | business_industrial.users.manage | Create temporary-password accounts, role-manage, assign dedicated stores, or deactivate B&I members |

B&I publishing fails closed unless the product is approved, not quarantined,
has a mapped eBay leaf category, complete measurement units, and the required
shipping evidence. Verified incidents quarantine local state immediately. For
tracked Inventory API offers, the integration withdraws the offer and re-reads
it until eBay reports `UNPUBLISHED`; failed or untracked targets remain
escalated with retry evidence. Signed enforcement webhooks remain fail-closed
until `EBAY_WEBHOOK_SECRET` is configured.

The catalog publish dialog reads the selected account's cached policies from
`/accounts/:id/policies` and sends optional connected-store target fields
(`fulfillmentPolicyId`, `paymentPolicyId`, `returnPolicyId`, profile names, and
`merchantLocationKey`) with single-target validation/publish requests. The
durable target stores these values in its JSON result payload and the worker
applies them when building the offer, so connected-store mappings take
precedence over stale catalog profile text. Bulk publish continues to resolve
each selected store's marketplace defaults server-side.

## B&I AI image intake (2026-09-10)

| Method | Path | Permission | Purpose |
|--------|------|------------|---------|
| POST/GET | `/api/business-industrial/image-intake/jobs` | business_industrial.import | Create and list organization-scoped image intake runs |
| GET | `/api/business-industrial/image-intake/jobs/:id` | business_industrial.import | Read upload and AI-processing progress |
| POST | `/api/business-industrial/image-intake/jobs/:id/upload` | business_industrial.import | Upload up to 50 images with relative folder paths per request |
| POST | `/api/business-industrial/image-intake/jobs/:id/start` | business_industrial.import | Queue sequential vision/OCR identification |
| GET | `/api/business-industrial/image-intake/jobs/:id/groups` and `/groups/:id` | business_industrial.import | Review grouped parts, source folders, evidence images, confidence, warnings, category, and item specifics |
| GET | `/api/business-industrial/image-intake/jobs/:id/export.xlsx` | business_industrial.import | Export Listings, Source Folders, and Image Assets worksheets |
| POST | `/api/business-industrial/image-intake/groups/:id/apply` | business_industrial.listings.create | Create one B&I draft from a reviewed image group |

The upload contract preserves relative paths and treats a final numeric dot
suffix as an instance marker (`Valve.1` and `Valve.2` belong to `Valve`). AI
identification, price estimates, and categories are advisory. Draft creation
requires a deliberate B&I category family and may carry a reviewer-confirmed
eBay condition ID; existing B&I compliance approval and eBay publish validation
remain mandatory before publication. Starting a partial/failed job creates a
new queue attempt and processes only pending or failed groups; completed groups
are preserved.

The listing validation endpoint returns one `results[]` entry per seller target,
with its own `blockingErrors` and `warnings`. Publishing fails closed when the
explicit condition ID is not supported by the selected eBay leaf category.

Serialized unit transitions are conditional database updates: only `available`
units can be allocated and only `allocated` units can be sold, preventing double
allocation or sale under concurrent requests. Private serial values are returned
only through the private review endpoint.

## Generic Auto Parts API scope (2026-09-11)

`/api/catalog-products*`, `/api/listings*`, and listing search/facet/export
queries are Auto Parts APIs. Authenticated requests are filtered server-side by
the user’s organization memberships, `vertical=automotive`, and existing
store/team access. Lookup-by-ID/SKU, edits, status changes, deletion, restore,
bulk profile changes, exports, revisions, and SKU sibling synchronization use
the same boundary and return not-found for inaccessible rows.

Historical rows with nullable organization/vertical fields are compatibility
data, not globally shared data: NULL-organization rows are included only when
the requester belongs to `LEGACY_AUTOMOTIVE_ORGANIZATION_ID`. New interactive
listing records are written with organization ownership and an automotive
vertical. Global catalog maintenance endpoints (`fix-condition-titles`,
`sanitize-titles`, and `backfill-categories`) require `catalog.clear`.

## B&I image intake Drive extension (2026-09-11)

POST /api/business-industrial/image-intake/jobs/from-drive requires
business_industrial.import and accepts folderUrl, optional maxItems from 1 to
200, optional skipFolderNames, and autoCreateDrafts. It queues the server-side worker, which prefers
BNI-1…BNI-N direct child folders, caps images at 12 per item, converts sources
to WebP before S3, and runs the same vision/enrichment flow. Job polling returns
processing counts, status, timestamps, and webpStorage; internal run accounting
is not exposed in the operator-facing intake response.
Drafts are projected into shared listing_records and never
published automatically.
The create, list, polling, group review, apply, upload, start, and export
endpoints accept organizationId and enforce the selected organization boundary.
For link-shared Drive files, the worker prefers each file's public
`webContentLink` for binary download and falls back to Drive `files.get` media;
this supports Drive security-update links when API-key media access is rejected.
B&I API score fields remain percentages from 0–100; Catalog persists the same
values as 0–1 ratios in its `numeric(5,4)` score columns.

## Shared vertical catalog API (2026-09-12)

The NestJS `CatalogModule` exposes the same contract for Fashion and Business & Industrial while retaining the vertical-specific domain services for edits, review, quarantine, and publish eligibility.

| Method | Path | Permission | Purpose |
|--------|------|------------|---------|
| GET | `/api/fashion/catalog/search` or `/api/business-industrial/catalog/search` | `<vertical>.access` + `<vertical>.listings.view` | Server-side search, pagination (`limit` 1–500, `offset`), sort, facets, q, price/image/stock/date/team/store filters, and `validationStatuses`. |
| POST | `.../search` and `.../search/facets` | view | Same as the GET routes, with the query as a JSON body. The page uses them when a `skus` list is set, because thousands of SKUs do not fit in a URL. Returns 200. |
| GET | `.../search/suggest` | view | Debounced SKU/title/brand/category/MPN suggestions scoped to the caller. |
| GET | `.../search/facets` | view | Filtered common, vertical-attribute, team, marketplace, stock, catalog-status, validation-status, and price facets. |
| GET | `.../products/:id` | view | Common product projection, safe review status, team metadata, and authorized publication summaries. |
| PATCH | `.../products/:id` | `<vertical>.listings.update` | Inline common-field/attribute/image updates delegated to the vertical service. |
| POST | `.../bulk/team` | `<vertical>.catalog.assign_team` | Assign selected IDs to an authorized active team or unassign. |
| POST | `.../bulk/policies` | `<vertical>.catalog.manage_policies` | Apply shipping/payment/return profiles to selected IDs. |
| POST | `.../bulk/delete` | `<vertical>.catalog.delete` | Soft-delete selected unpublished, non-quarantined catalog products; published items fail closed. |
| POST | `.../export` | `<vertical>.catalog.export` | Server-side CSV of the filtered dataset or explicit product IDs; private evidence is excluded. |
| POST | `/api/fashion/ebay/listings/publish-bulk` | `fashion.access` + `fashion.publish` | Durable Fashion multi-store publish job for approved products and dedicated Fashion stores. |

All query/body DTOs are strict under the global `ValidationPipe`. Every query resolves organization membership, vertical, team scope, and accessible store IDs server-side. Publication facets and summaries never count or expose channels from inaccessible stores. Quarantined/manual-review records cannot be inline-edited, bulk-mutated, or published through the shared workspace.
`skus` (2026-12-14): an exact SKU list, matched case-insensitively (`lower(sku) = ANY(...)`, served by `idx_catalog_products_org_vertical_lower_sku`). It accepts up to 20,000 SKUs of at most 120 characters each. GET accepts `skus=a,b`; POST bodies and the export `query` take an array. It combines with every other filter. When `skus` is set, the search response adds `skuMatch: { requested, found, missing }`. That counts the listed SKUs that exist in the caller's catalogue, ignoring the other filters, and `missing` holds the first 500 not found, as typed.
Facet category buckets return the stable category ID as `value` and the human category name as `label`; the query accepts either ID or legacy name values for compatibility with saved links. Imported date bounds are ISO timestamps, with the client sending the day after `importedTo` because the server applies an exclusive upper bound. The publish-job target response includes the original `errorPayload` plus normalized `errorMessage`/`lastErrorMessage` fields, and `completed_with_errors` is terminal. When the caller has no accessible publication stores, the marketplace facet is returned as an empty array rather than generating an invalid empty `IN ()` predicate; other product and vertical-attribute facets remain available.

For Business & Industrial, the curated attribute-facet allowlist follows the
fields populated by the importer and image-intake pipeline:
`categoryFamily`, `manufacturer`, `model`, `mpn`, `inventoryMode`,
`shippingMode`, `inputVoltage`, `inputFrequency`, `mounting`,
`countryOfOrigin`, `ratedVoltage`, `ratedCurrent`, `series`, and
`enclosureRating`. Empty automotive fields are not presented in the B&I UI.

All query/body DTOs are strict under the global `ValidationPipe`. Every query resolves organization membership, vertical, team scope, and accessible store IDs server-side. Publication facets and summaries never count or expose channels from inaccessible stores. Quarantined/manual-review records cannot be inline-edited, bulk-mutated, or published through the shared workspace.

## Warehouse stock (`/api/stock`)

Added 2026-10-05. Design: [WAREHOUSE_INVENTORY.md](WAREHOUSE_INVENTORY.md). Every route takes an optional `organizationId` query param (active workspace). The class-level guard is `stock.view`; route-level permissions are listed below. The 409 `INSUFFICIENT_STOCK` body is `{ message, code, details[] }`.

| Method & path | Permission | Notes |
|---|---|---|
| `GET summary` · `GET setup/status` | view | KPIs; `initialized` flag |
| `POST setup/bootstrap` `{dryRun, openingBalances?, claimUnscopedAutomotive?, defaultWarehouseCode?, defaultWarehouseName?}` | warehouses.manage | Idempotent backfill; dry run rolls back |
| `GET/POST warehouses` · `PATCH warehouses/:id` | view / warehouses.manage | |
| `GET/POST warehouses/:id/locations` · `POST …/locations/generate {aisles[], racks, shelves, prefix?}` · `PATCH locations/:id` | view / warehouses.manage | Bins |
| `GET stores` · `PUT stores/:storeId/links {links[]}` · `PATCH stores/:storeId/policy` | view / warehouses.manage / channel_sync.manage | Store ↔ warehouse links, push policy |
| `GET/PUT users/:userId/warehouses` | warehouses.manage | Warehouse restriction |
| `GET items?q&warehouseId&filter&sourcingMode&status&sort&dir&limit&offset` · `POST items` · `GET/PATCH items/:id` | view / receive | SKU master + aggregates |
| `GET/PUT items/:id/sources` · `DELETE items/:id/sources/:sourceId` | view / procure | Supplier offers |
| `POST scan {code}` | view | SKU/barcode → item, bin, unit |
| `POST receive` · `POST move` · `POST adjust` · `POST damage` | receive / move / adjust / adjust | `idempotencyKey` supported on receive/adjust/move |
| `GET documents?type&status&warehouseId&supplierId` · `GET documents/:id` · `POST documents/:id/cancel` | view / move | |
| `POST adjustments` · `POST adjustments/:id/approve` | adjust / adjust.approve | |
| `POST transfers` · `POST transfers/:id/ship` · `POST transfers/:id/receive {lines[]}` | move / move / receive | In-transit as inbound |
| `POST counts` · `PUT counts/:id/lines` · `POST counts/:id/submit` | count | Blind count |
| `GET movements?itemId&warehouseId&type&orderId&documentId&from&to` | view | Ledger |
| `GET reports/valuation` · `GET reports/aging` | valuation.view / view | |
| `GET/POST suppliers` · `PATCH suppliers/:id` | view / procure | |
| `GET procurement/summary` · `GET/POST procurement/requests` · `PATCH procurement/requests/:id` · `POST …/:id/cancel` · `POST …/:id/dropship` | view / procure | Stock to acquire |
| `GET/POST procurement/reorder` | view / procure | Reorder-point suggestions |
| `POST purchase-orders` · `POST purchase-orders/from-requests` · `POST purchase-orders/:id/order` · `POST …/:id/receive` · `POST …/:id/cancel` | procure / receive | Receive-to-order |
| `GET orders/exceptions` · `GET orders/pick-list?warehouseId` · `GET orders/:orderId` · `POST orders/:orderId/allocate` · `POST orders/:orderId/pick` · `POST orders/:orderId/lines/:orderItemId/link {itemId}` | view / fulfil | |
| `GET channel-sync?storeId&status&driftOnly` · `GET channel-sync/summary` · `POST channel-sync/resync?storeId` | view / channel_sync.manage | Shadow vs pushed quantities |

The Orders API now returns `order_items.inventoryItemId` and `stockStatus`.


### Item locations (`/api/stock/item-locations`, 2026-12-19)

Where each SKU sits (warehouse, optional bin). All accept `?organizationId=`. Design: [WAREHOUSE_INVENTORY.md §10a](WAREHOUSE_INVENTORY.md#10a-item-locations-2026-12-19).

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/api/stock/item-locations?q=&warehouseId=&locationId=&filter=&source=&limit=&offset=` | `stock.view` | Paged list. `q` matches SKU, parent SKU, title, batch or bin (exact SKU first). `filter` ∈ `unbinned`, `edited`, `needs_push`, `in_stock`, `reserved`, `sent`, `check`, `removed`; `source` ∈ `omni`, `sellerpundit`, `warehouse_sheet`. Rows add `state`, `onHand`, `reserved`, `alsoIn`, `salesFrom` (2026-12-26). Without a state filter, `sent` and `removed` rows are left out. |
| GET | `/api/stock/item-locations/summary` | `stock.view` | `total`, `unbinned`, `needsPush`, `fromSellerPundit`, `lastImportAt`, `followed`, `reserved`, `sent`, `toCheck`, `byWarehouse[]`. Totals leave out sent and removed rows. |
| GET | `/api/stock/item-locations/by-sku?skus=a,b` | `stock.view` | Up to 500 SKUs, matched case-insensitively on stock label or parent SKU. `{ locations: { <SKU>: Row[] } }`. |
| GET | `/api/stock/item-locations/:id` | `stock.view` | One row, with `orders[]` (`orderId, store, status, orderedAt`; no buyer data). |
| GET | `/api/stock/item-locations/:id/history` | `stock.view` | Up to 200 events, newest first. |
| POST | `/api/stock/item-locations` | `stock.move` | `{ sku, parentSku?, title?, warehouseId, locationId?, batchNo?, quantity?, note? }`. With a quantity the item is followed through orders. Source `omni`. 400 if the SKU already has a location in that warehouse. |
| PATCH | `/api/stock/item-locations/:id` | `stock.move` | `{ warehouseId?, locationId? (null clears), batchNo?, note?, backInStock? }`. Moving warehouse without a bin clears the bin. Sets `editedInOmniAt`, `needsPush` for imported rows; writes history. No stock change. |
| POST | `/api/stock/item-locations/import/structure` | `stock.warehouses.manage` | `{ source: 'sellerpundit', dryRun, warehouses[], racks[], shelves[], bins[] }` (SellerPundit field names). Report: created / linked / updated / unchanged for warehouses and bins, skipped. Own rate limit (20/s, 400/min, 4,000/h). |
| POST | `/api/stock/item-locations/import/rows` | `stock.warehouses.manage` | `{ source, dryRun, overwriteOmniEdits?, rows[≤1000] }`; row = `parentSku, warehouseSku, title, mappingId, quantity, warehouseId/Code/Name, rackId/Code, shelfId/Code, binId/Code, batchNo`. Report: `created, moved, updated, unchanged, keptOmniEdits, skipped, warehousesCreated, locationsCreated, knownInOmni, byWarehouse, problems[≤50], unknownSkuSamples[≤20]`. Same rate limit. |
| POST | `/api/stock/item-locations/import/sheet` | `stock.warehouses.manage` | (2026-12-26) `{ warehouseId \| newWarehouse{code,name}, dryRun = true, salesFrom?, removeMissing?, overwriteOmniEdits?, rows[≤20000]{sku, box?, quantity?} }`. Report: that of `import/rows` plus `warehouse`, `respelled`, `missing`, `states`. [WAREHOUSE_SHEETS_IMPORT.md](../operations/WAREHOUSE_SHEETS_IMPORT.md). |

`POST /api/pim/lookup` matches now include `locations[]` (`sku, parentSku, warehouse, warehouseName, bin, batchNo, sourceQuantity`).

## Fashion Quick Capture and activity reporting (2026-10-09)

All routes below use the global /api prefix and Fashion RBAC. Capture drafts remain outside the shared Catalog until an authorized user promotes them.

| Method | Path | Permission | Purpose |
|---|---|---|---|
| POST | /api/fashion/listings/photos?sku=... | fashion.access + fashion.listings.create | Accept JPEG, PNG, or WebP and store normalized WebP images; optional SKU names stored objects. |
| GET | /api/fashion/measurement-templates | fashion.access | Return the available measurement chart templates. |
| GET/POST | /api/fashion/warehouses | fashion.listings.view / fashion.settings.manage | List or create organization Fashion warehouses. |
| PATCH | /api/fashion/warehouses/:warehouseId | fashion.settings.manage | Rename, deactivate, or update a warehouse. |
| GET | /api/fashion/intake/batches | fashion.listings.create | List batch counters used by the SKU generator. |
| POST | /api/fashion/intake/sku | fashion.listings.create | Allocate the next SKU for a batch and optional size suffix. |
| GET | /api/fashion/intake | fashion.listings.view | Paginated intake history with batch, status, text, and source filters. |
| POST | /api/fashion/intake | fashion.listings.create | Save photo-slot data and enqueue identification in BullMQ. |
| POST | /api/fashion/listings/:id/identify | fashion.listings.update | Queue or retry identification on an eligible saved draft. |
| POST | /api/fashion/intake/:id/add-to-catalog | fashion.listings.create | Explicitly promote an eligible processed capture to shared Catalog. |
| GET | /api/fashion/reports/activity | fashion.listings.view | Paginated activity, item provenance, user counts, and publication target details with filters. |
| GET | /api/fashion/reports/activity/export | fashion.listings.view | CSV export of the filtered report, capped at 250,000 rows. |
| POST | /api/fashion/listings/size-chart | fashion.listings.create | Generate a branded size-chart image and store it as WebP. |
| POST | /api/fashion/listings/photos/banner | fashion.listings.create | Apply a text banner to an organization-owned image copy. |

The Fashion Catalog publisher accepts a storePolicies array alongside listingIds and storeIds. Each selected store must appear exactly once and may supply fulfillment, payment, and return policy names. The existing durable eBay bulk publish job stores the selected overrides on each target.

## MCP server for AI assistants (2026-12-07)

The MCP endpoint is public to the JWT guard, because it takes its own OAuth tokens:
- `POST /api/mcp` — Streamable HTTP, JSON-RPC: `initialize` (per-user instructions), `ping`,
  `tools/list`, `tools/call`, `prompts/list`, `prompts/get`, and empty `resources/list` and
  `resources/templates/list` (2026-12-19).
  Answers 401 with `WWW-Authenticate: Bearer resource_metadata=…` when no valid MCP token is sent.
- `GET` and `DELETE /api/mcp` return 405.

OAuth endpoints:
- `GET /.well-known/oauth-protected-resource[/api/mcp]` and
  `GET /.well-known/oauth-authorization-server` sit at the site root, outside the `api` prefix.
- `POST /api/mcp/oauth/register` (RFC 7591).
- `GET` and `POST /api/mcp/oauth/authorize` — server-rendered sign-in and consent page.
- `POST /api/mcp/oauth/token` — `authorization_code` with PKCE S256, and `refresh_token`.
- `POST /api/mcp/oauth/revoke`.

### WhatsApp assistant (`/api/wati`, 2026-12-18)

- `POST /api/wati/webhook/:secret` — public; WATI Message Received and Session Message Sent (`sessionMessageSent`, `sessionMessageSent_v2`) payloads; `{accepted, reason?}`; 404 on a wrong secret.
- `GET /api/wati/status`, `GET /api/wati/accounts`, `GET /api/wati/conversations?accountId&status&stage&page`, `GET /api/wati/conversations/:id` — `whatsapp.view`.
- `POST /api/wati/accounts`, `PATCH /api/wati/accounts/:id`, `POST /api/wati/accounts/:id/test`, `GET /api/wati/accounts/:id/webhook`, `POST /api/wati/accounts/:id/rotate-webhook` — `whatsapp.manage`.
- `POST /api/wati/conversations/:id/return-to-bot`, `POST /api/wati/conversations/:id/take-over`, `POST /api/wati/simulate {messages}` — `whatsapp.manage`.
Details: [WATI_ASSISTANT.md](WATI_ASSISTANT.md#api).

**Live eBay fitment revise (2026-12-19):**
- `GET /api/ebay-fitment/products/:id/targets?marketplace=US|GB|DE|AU` — `listings.view` + `catalog.view`; the catalogue product must be in the user's automotive scope. Returns `{product: {id, sku, title, partNumbers}, compatibilityRows, targets: [{source: omni|mirror, itemId, storeId, storeName, marketplaceId, sku, offerId, channelId, publishedListingId, title, access, partNumberMatch, revisable, skipReason?}]}`. Synced (mirror) listings are `revisable` only when their title shows one of the product's part numbers.
- `POST /api/ebay-fitment/products/:id/revise {marketplace?, itemIds?: string[] (≤ 50)}` — `listings.view` + `catalog.view` + `listings.revise`; revises in place (Inventory offer update or Trading ReviseItem, then GetItem check), never re-creates. 400 when the product has no validated fitment or an item id is not one of its live listings; 503 when the shared Trading pool would drop below 1,500. Returns `{productId, sku, compatibilityRows, results: [{itemId, storeName, source, status: revised|ended|failed|no_access|skipped, message?}]}`; `skipped` = synced listing whose title does not show the part number (never revised).

`PATCH /api/catalog-products/:id` also accepts `fitmentRows` (a list of objects or null) since 2026-12-19.

**AI approvals (2026-12-19), permission `mcp.write`, normal web JWT:**
- `GET /api/mcp/approvals` — `{enabled, approvals[], actions[]}` of the signed-in user.
- `GET /api/mcp/approvals/:id` — `{enabled, approval, action}`; 404 for another user's.
- `POST /api/mcp/approvals/:id/approve` — 200 with the approval (status `approved`, `actionId`);
  403 for tokens with the `mcp` claim (assistant-minted) or the `omni-core-mcp` user agent;
  409 when not pending or another run of the user is active; 503 when
  `MCP_ACTIONS_ENABLED` is not `true`.
- `POST /api/mcp/approvals/:id/reject` — 200.
- `POST /api/mcp/approvals/actions/:id/cancel` — stops a queued or running action.

`POST /api/pim/suggestions/reject` was fixed the same day: its SQL used a literal number
instead of a `$n` placeholder for `decided_by`, so every reject failed.

Read tools call the GET routes above as the signed-in user; action tools prepare plans for
the approval routes. Details:
[MCP_SERVER.md](MCP_SERVER.md).

## Product Information Management (`/api/pim`) (2026-12-13)

Controller `backend/src/pim/pim.controller.ts`. All routes need `pim.view`; the POST routes also need `pim.manage`. Full description: docs/product/pim.md.

| Method | Path | Returns |
|---|---|---|
| GET | `/pim/overview` | `{products, summary, analysis, lastImport, catalogSync, rules, suggestionRules, notInSource}`. `summary` is the stored digest of the last analysis (with `catalogSync` and `sourceRefresh` after a manual or daily run; `sources` is always the by-source list, empty for runs stored 2026-12-19 to 2026-12-21). `lastImport` is the last export-file import; `catalogSync` is `{finishedAt, added, updated}` of the last catalogue → PIM sync, or null (2026-12-19) |
| GET | `/pim/products` | `{total, page, pageSize, items, fuzzy?}`. Filters: `q, brand, categoryId, source, stockSource, make, partType, condition, ebayStatus, issue, locale, minScore, maxScore, priceMin, priceMax, year, inStock, hasImages`. `stockSource` is one of the business buckets (New vendor, AKAA Own Stock, Blackline Owned Used, 600-car inventory) or `(none)` for not assigned; `sort`, `page`, `pageSize` (max 200). With `compact=true` and `fields=a,b` returns `{columns, rows}` |
| GET | `/pim/products/facets` | Buckets for brand, source, make, partType, condition, ebayStatus, locale, categoryId and issue under the same filters. Cached 30 s |
| GET | `/pim/products/:id` | One product with findings, suggestions, part numbers, other SKUs of the same part number, `fitments` (up to 300 year ranges) and `sources` (catalogue / eBay listings / listing record, matched by SKU) |
| GET | `/pim/aggregate` | `{groupBy, groups, columns, rows}`: products, units, stockValue, avgPrice, medianPrice, avgQuality, ready, optimize, blocked per group. `groupBy` is a named dimension or `specific:<name>` |
| GET | `/pim/suggestions` | Suggestions by `rule` and `status`, plus counts per rule |
| POST | `/pim/suggestions/apply` | Body `{ids}` or `{rule}`, optional `minConfidence`. Writes the product master and starts an analysis. `{applied, analysisStarted, analysisQueued}`; queued means one is running and another follows it |
| POST | `/pim/suggestions/reject` | Body `{ids}` or `{rule}`. `{rejected}` |
| POST | `/pim/analysis/run` | Starts an analysis in the background unless one is running. `{started, runId}`. Since 2026-12-19 it first syncs new and changed catalogue products into PIM and refreshes sources in slices (as the daily 01:30 UTC run does); with too little free disk the run fails with that message |

There is no HTTP import. Data is loaded with `npm run pim:import`.

## Catalog review list (2027-01-02)

| Route | Permission | What it does |
|---|---|---|
| `GET /api/listings/review` | `listings.view` | Takes the `/listings/search` filters and sort; returns `{ total, limit, rows }`, one narrow row per SKU, at most 10,000, without descriptions. |
| `POST /api/listings/review-save` | `listings.update` | `{ edits: [{ id, version, listing?, product? }] }`, at most 100. Each runs the `PATCH /listings/:id/product` save; returns `{ results }` per id, with `conflict` on a version mismatch. |
| `PUT /api/listings/review-marks` | `listings.update` | `{ ids, status: 'reviewed' \| 'follow_up' \| null }`, at most 1,000. |

These two writes and `PATCH /listings/:id/product` allow 50 a second, 600 a minute and 10,000 an hour.
